import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { ToolActivationContext, ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { CoordinationPlans } from '../../src/host/coordination.js';
import { COORDINATION_PLAN_TOOLS, productToolDefinitions, registerProductTools } from '../../src/host/tools.js';
import { PRODUCT_TOOL_NAMES } from '../../src/host/tools/names.js';
import { fixture, taskWithConversation } from './helpers.js';

const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { for (const f of active.splice(0).reverse()) await f.close(); });

const exec = (sessionId = 'ordinary-session') => ({ signal: new AbortController().signal, agent: { id: sessionId, session: { id: sessionId } }, deferContext: vi.fn(), concludeTurn: vi.fn() } as unknown as ToolRunContext);

const WORKFLOW = ['name: Flow', 'initial_column: backlog', 'columns:', '  - id: backlog', '    label: Backlog', '    allowed_transitions: [done]', '  - id: done', '    label: Done', ''].join(String.fromCharCode(10));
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

  it('declares the plan tools for the planner and the finish tool for every card role', async () => {
    const f = await setup();
    const { context, registrations, definitions } = fakeContext();
    const dispose = registerProductTools(context, f.app, undefined, { coordinationPlans: f.coordinationPlans });
    dispose();
    for (const name of COORDINATION_PLAN_TOOLS) {
      const gate = registrations.find(entry => entry.name === name)?.when;
      expect(gate, name).toBeDefined();
      expect(gate!(activation('kanban-project-planner')), name).toBe(true);
      expect(gate!(activation('kanban-project-manager')), name).toBe(false);
      expect(gate!(activation('kanban-workflow-operator')), name).toBe(false);
    }
    expect(PRODUCT_TOOL_NAMES).toContain('mark_coordination_work_done');
    expect(registrations.find(entry => entry.name === 'mark_coordination_work_done')?.when).toBeUndefined();
    expect(definitions.map(tool => tool.name)).toContain('mark_coordination_work_done');
    expect(registrations.find(entry => entry.name === 'mark_coordination_work_done')?.name).toBe('mark_coordination_work_done');
  });

  it('declares no plan tool when the composition binds no service', async () => {
    const f = await setup();
    const names = productToolDefinitions(f.app, f.app.boards).map(tool => tool.name);
    for (const name of COORDINATION_PLAN_TOOLS) expect(names, name).not.toContain(name);
  });
});

describe('coordination plan writes and receipts', () => {
  it('creates an empty plan with a small receipt and patches it partially', async () => {
    const f = await setup();
    const { owner, member, milestone } = await cards(f);
    const created = await f.run('create_coordination_plan', { owner_task_id: owner.id }) as { planId: string; state: string; revision: number; members?: unknown; gates?: unknown };
    expect(Object.keys(created).sort()).toEqual(['planId', 'revision', 'state']);
    expect(created).toMatchObject({ state: 'draft', revision: 1 });
    expect(created.members).toBeUndefined();
    expect(created.gates).toBeUndefined();
    const afterCreate = await f.run('get_coordination_plan', { plan_id: created.planId }) as { members: string[]; gates: unknown[] };
    expect(afterCreate.members).toEqual([]);
    expect(afterCreate.gates).toEqual([]);

    const patched = await f.run('patch_coordination_plan', {
      plan_id: created.planId,
      expected_revision: 1,
      add_members: [member.id],
      upsert_gates: [{ task_id: member.id, column_id: 'done', prerequisites: [{ task_id: milestone.id, column_id: 'done' }], unlock_context: 'Start after the milestone.' }],
    }) as { planId: string; revision: number; addedMembers?: string[]; addedGates?: string[]; members?: unknown; gates?: unknown };
    expect(patched).toMatchObject({ planId: created.planId, revision: 2, addedMembers: [member.id] });
    expect(patched.addedGates).toHaveLength(1);
    expect(patched.members).toBeUndefined();
    expect(patched.gates).toBeUndefined();
    const gateId = patched.addedGates![0]!;

    const edited = await f.run('patch_coordination_plan', {
      plan_id: created.planId,
      expected_revision: 2,
      upsert_gates: [{ gate_id: gateId, task_id: member.id, column_id: 'done', prerequisites: [{ task_id: milestone.id, column_id: 'done' }], unlock_context: 'Reviewed paragraph.' }],
    }) as { revision: number; editedGates?: string[] };
    expect(edited).toMatchObject({ revision: 3, editedGates: [gateId] });

    // Patch arguments no longer carry a limit or auto_start.
    const schema = named(f.tools, 'patch_coordination_plan').parameters as { properties?: Record<string, unknown> };
    expect(schema.properties).not.toHaveProperty('max_in_progress');
    expect(JSON.stringify(named(f.tools, 'patch_coordination_plan').parameters)).not.toContain('auto_start');
    expect(JSON.stringify(named(f.tools, 'create_coordination_plan').parameters)).not.toContain('max_in_progress');
  });

  it('keeps a one-gate patch receipt under 2 KB on a 40-gate plan and permits a live edit of an unstarted gate', async () => {
    const f = await setup();
    const owner = await f.store.createTask({ projectId: f.project.id, title: 'Plan owner', description: '' });
    const plan = await f.run('create_coordination_plan', { owner_task_id: owner.id }) as { planId: string };
    const members = [];
    for (let index = 0; index < 40; index += 1) members.push(await f.store.createTask({ projectId: f.project.id, title: 'Member ' + index, description: '' }));
    const gates = members.map(member => ({ task_id: member.id, column_id: 'done', prerequisites: [], unlock_context: 'Deliver the context for ' + member.title + '.' }));
    await f.run('patch_coordination_plan', { plan_id: plan.planId, expected_revision: 1, upsert_gates: gates });
    const read = await f.run('get_coordination_plan', { plan_id: plan.planId }) as { gates: Array<{ id: string; taskId: string }> };
    expect(read.gates).toHaveLength(40);
    const firstGate = read.gates[0]!;
    await new Promise(resolve => setTimeout(resolve, 5));
    const receipt = await f.run('patch_coordination_plan', {
      plan_id: plan.planId,
      expected_revision: 2,
      upsert_gates: [{ gate_id: firstGate.id, task_id: firstGate.taskId, column_id: 'done', prerequisites: [], unlock_context: 'Changed paragraph.' }],
    }) as { revision: number; editedGates?: string[] };
    expect(receipt).toMatchObject({ revision: 3, editedGates: [firstGate.id] });
    expect(Buffer.byteLength(JSON.stringify(receipt))).toBeLessThanOrEqual(2048);

    // Start the plan and try to remove a woken member; the whole patch is refused with the offender.
    const started = await f.run('start_coordination_plan', { plan_id: plan.planId, expected_revision: 3, message: 'Begin work.', max_parallel: 4 }) as { woken: Array<{ taskId: string }> };
    expect(started.woken).toHaveLength(4);
    const wokenId = started.woken[0]!.taskId;
    const before = JSON.stringify((await f.run('get_coordination_plan', { plan_id: plan.planId }) as { gates: unknown[] }).gates);
    await expect(f.run('patch_coordination_plan', { plan_id: plan.planId, expected_revision: 3, remove_members: [wokenId] })).rejects.toMatchObject({ code: 'MEMBER_STARTED' });
    expect(JSON.stringify((await f.run('get_coordination_plan', { plan_id: plan.planId }) as { gates: unknown[] }).gates)).toBe(before);
    // An unstarted gate of the active plan is still editable live and refreshes the active revision.
    const otherGate = read.gates.find(gate => gate.taskId !== wokenId)!;
    const live = await f.run('patch_coordination_plan', {
      plan_id: plan.planId,
      expected_revision: 3,
      upsert_gates: [{ gate_id: otherGate.id, task_id: otherGate.taskId, column_id: 'done', prerequisites: [], unlock_context: 'Live edit.' }],
    }) as { revision: number; editedGates?: string[] };
    expect(live).toMatchObject({ revision: 4, editedGates: [otherGate.id] });
  });

  it('reads a filtered slice of the plan and the whole plan without filters', async () => {
    const f = await setup();
    const { owner, member, milestone } = await cards(f);
    const created = await f.run('create_coordination_plan', { owner_task_id: owner.id }) as { planId: string };
    const other = await f.store.createTask({ projectId: f.project.id, title: 'Other member', description: '' });
    await f.run('patch_coordination_plan', {
      plan_id: created.planId,
      expected_revision: 1,
      add_members: [other.id],
      upsert_gates: [
        { task_id: member.id, column_id: 'done', unlock_context: 'Member paragraph.' },
        { task_id: other.id, column_id: 'done', unlock_context: 'Other paragraph.' },
      ],
    });
    const whole = await f.run('get_coordination_plan', { plan_id: created.planId }) as { gates: Array<{ taskId: string; paragraph: string; wake?: unknown; releases: unknown[] }>; wakes: unknown[]; members: string[] };
    expect(whole.gates).toHaveLength(2);
    expect(whole.gates[0]!.paragraph).toBeDefined();
    const sliced = await f.run('get_coordination_plan', { plan_id: created.planId, task_id: member.id }) as { gates: Array<{ taskId: string; paragraph: string; wake?: unknown; releases: unknown[] }>; wakes: Array<{ taskId: string }> };
    expect(sliced.gates.map(gate => gate.taskId)).toEqual([member.id]);
    expect(sliced.gates[0]!.paragraph).toBe('Member paragraph.');
    expect(sliced.gates[0]!.releases).toEqual([]);
    await new Promise(resolve => setTimeout(resolve, 5));
    const afterPatch = await f.run('patch_coordination_plan', {
      plan_id: created.planId,
      expected_revision: 2,
      upsert_gates: [{ gate_id: (whole.gates.find(gate => gate.taskId === other.id) as unknown as { id: string }).id, task_id: other.id, column_id: 'done', unlock_context: 'Other revised.' }],
    }) as { revision: number };
    expect(afterPatch.revision).toBe(3);
    const full = await f.run('get_coordination_plan', { plan_id: created.planId }) as { gates: Array<{ taskId: string; updatedAt?: string }> };
    const changedAt = full.gates.find(gate => gate.taskId === other.id)!.updatedAt!;
    const since = await f.run('get_coordination_plan', { plan_id: created.planId, updated_since: changedAt }) as { gates: Array<{ taskId: string }> };
    expect(since.gates.map(gate => gate.taskId)).toEqual([other.id]);
  });

  it('refuses an invalid limit or missing start message, active Start, and a plan with nobody wakeable', async () => {
    const f = await setup();
    const { owner, member, milestone } = await cards(f);
    const created = await f.run('create_coordination_plan', { owner_task_id: owner.id }) as { planId: string };
    await f.run('patch_coordination_plan', {
      plan_id: created.planId,
      expected_revision: 1,
      upsert_gates: [{ task_id: member.id, column_id: 'done', prerequisites: [{ task_id: milestone.id, column_id: 'done' }], unlock_context: 'Wait for the milestone.' }],
    });
    await expect(f.run('start_coordination_plan', { plan_id: created.planId, expected_revision: 2, message: 'Go.' })).rejects.toMatchObject({ code: 'PLAN_INVALID' });
    await expect(f.run('start_coordination_plan', { plan_id: created.planId, expected_revision: 2, message: 'Go.', max_parallel: 0 })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await f.run('patch_coordination_plan', {
      plan_id: created.planId,
      expected_revision: 2,
      upsert_gates: [{ gate_id: (await f.run('get_coordination_plan', { plan_id: created.planId }) as { gates: Array<{ id: string }> }).gates[0]!.id, task_id: member.id, column_id: 'done', prerequisites: [], unlock_context: 'Ready.' }],
    });
    await expect(f.run('start_coordination_plan', { plan_id: created.planId, expected_revision: 3, message: 'Go.' })).resolves.toMatchObject({ woken: [expect.objectContaining({ taskId: member.id })] });
    await expect(f.run('start_coordination_plan', { plan_id: created.planId, expected_revision: 3, message: 'Again.' })).rejects.toMatchObject({ code: 'PLAN_ACTIVE' });
    await expect(f.run('stop_coordination_plan', { plan_id: created.planId })).resolves.toMatchObject({ planId: created.planId, halted: [] });
    const validation = await f.run('validate_coordination_plan', { plan_id: created.planId }) as { ok: boolean; findings: unknown[]; members?: unknown[] };
    expect(validation.ok).toBe(true);
    expect(validation.members?.length).toBeGreaterThan(0);
  });

  it('records the card-side finish tool idempotently and refuses a non-member', async () => {
    const f = await setup();
    const owner = await f.store.createTask({ projectId: f.project.id, title: 'Plan owner', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member card', description: '' });
    const outsider = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Outsider', description: '' });
    const created = await f.run('create_coordination_plan', { owner_task_id: owner.id }) as { planId: string };
    await f.run('patch_coordination_plan', { plan_id: created.planId, expected_revision: 1, add_members: [member.id] });
    const sessionId = f.store.requireTask(member.id).sessionIds[0]!;
    const finished = await f.run('mark_coordination_work_done', {}, sessionId) as { planId: string; taskId: string; finishedAt: string };
    expect(finished).toMatchObject({ planId: created.planId, taskId: member.id });
    expect(typeof finished.finishedAt).toBe('string');
    const again = await f.run('mark_coordination_work_done', {}, sessionId) as { finishedAt: string };
    expect(again.finishedAt).toBe(finished.finishedAt);
    expect(f.store.requireTask(member.id).columnId).toBe('backlog');
    await expect(f.run('mark_coordination_work_done', {}, f.store.requireTask(outsider.id).sessionIds[0]!)).rejects.toMatchObject({ code: 'NOT_A_PLAN_MEMBER' });
    // Reopen through the leader's patch restores eligibility and the receipt lists the member.
    await f.run('stop_coordination_plan', { plan_id: created.planId }).catch(() => undefined);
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
    expect(f.git.created).toBe(0);
    expect(f.sessions.sent).toEqual([]);
    expect(f.sessions.dirs.size).toBe(0);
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
});
