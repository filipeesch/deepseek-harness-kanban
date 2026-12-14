import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { CoordinationPlans } from '../../src/host/coordination.js';
import { productToolDefinitions } from '../../src/host/tools.js';
import { fixture } from './helpers.js';

const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { for (const f of active.splice(0).reverse()) await f.close(); });

const exec = (sessionId = 'planner-session') => ({ signal: new AbortController().signal, agent: { id: sessionId, session: { id: sessionId } }, deferContext: vi.fn(), concludeTurn: vi.fn() } as unknown as ToolRunContext);

const WORKFLOW = ['name: Flow', 'initial_column: backlog', 'columns:', '  - id: backlog', '    label: Backlog', '    allowed_transitions: [done]', '  - id: done', '    label: Done', '    on_enter_prompt: |', '      Finish the task.', ''].join(String.fromCharCode(10));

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
  const run = (name: string, args: Record<string, unknown>): Promise<unknown> => named(tools, name).execute(args, exec());
  return { ...f, run };
}

describe('automatic-start planner tool arguments', () => {
  it('creates and patches auto_start gates and max_in_progress with revision guards', async () => {
    const f = await setup();
    const owner = await f.store.createTask({ projectId: f.project.id, title: 'Plan owner', description: '' });
    const member = await f.store.createTask({ projectId: f.project.id, title: 'Member card', description: '' });
    const created = await f.run('create_coordination_plan', {
      owner_task_id: owner.id,
      max_in_progress: 2,
      gates: [{ task_id: member.id, column_id: 'done', unlock_context: 'Start when ready.', auto_start: true }],
    }) as { planId: string; maxInProgress?: number; gates: Array<{ id: string; autoStart?: boolean }> };
    expect(created.maxInProgress).toBe(2);
    expect(created.gates[0]!.autoStart).toBe(true);

    const limited = await f.run('patch_coordination_plan', { plan_id: created.planId, expected_revision: 1, max_in_progress: 3 }) as { revision: number; maxInProgress?: number };
    expect(limited).toMatchObject({ revision: 2, maxInProgress: 3 });
    await expect(f.run('patch_coordination_plan', { plan_id: created.planId, expected_revision: 1, max_in_progress: 4 })).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    await expect(f.run('patch_coordination_plan', { plan_id: created.planId, expected_revision: 2, max_in_progress: 0 })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(f.run('patch_coordination_plan', { plan_id: created.planId, expected_revision: 2, max_in_progress: 21 })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(f.run('patch_coordination_plan', { plan_id: created.planId, expected_revision: 2, max_in_progress: 1.5 })).rejects.toMatchObject({ code: 'INVALID_ARGS' });

    const stoppedPatch = await f.run('patch_coordination_plan', { plan_id: created.planId, expected_revision: 2, upsert_gates: [{ gate_id: created.gates[0]!.id, task_id: member.id, column_id: 'done', unlock_context: 'Revised.', auto_start: false }] }) as { revision: number; gates: Array<{ autoStart?: boolean }> };
    expect(stoppedPatch.revision).toBe(3);
    expect(stoppedPatch.gates[0]!.autoStart).toBe(false);
    await f.run('start_coordination_plan', { plan_id: created.planId, expected_revision: 3 });
    await expect(f.run('patch_coordination_plan', { plan_id: created.planId, expected_revision: 3, max_in_progress: 4 })).rejects.toMatchObject({ code: 'PLAN_ACTIVE' });
    await expect(f.run('create_coordination_plan', { owner_task_id: owner.id, max_in_progress: 5 })).rejects.toMatchObject({ code: 'PLAN_EXISTS' });
  });
});
