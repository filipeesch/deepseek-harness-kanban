import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { CoordinationPlans } from '../../src/host/coordination.js';
import { productToolDefinitions } from '../../src/host/tools.js';
import { fixture } from './helpers.js';

const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { for (const f of active.splice(0).reverse()) await f.close(); });

const exec = () => ({ signal: new AbortController().signal, agent: { id: 'planner-session', session: { id: 'planner-session' } }, deferContext: vi.fn(), concludeTurn: vi.fn() } as unknown as ToolRunContext);
const FLOW = ['name: Flow', 'initial_column: queue', 'columns:', '  - id: queue', '    label: Queue', '    allowed_transitions: [work]', '  - id: work', '    label: Work', '    on_enter_prompt: |', '      Do the work.', '    allowed_transitions: [review]', '  - id: review', '    label: Review', '    on_enter_prompt: |', '      Review it.', '    allowed_transitions: [done]', '  - id: done', '    label: Done', ''].join('\n');

function named(definitions: ToolDefinition[], name: string): ToolDefinition {
  const definition = definitions.find(value => value.name === name);
  if (!definition) throw new Error('Missing tool ' + name);
  return definition;
}

async function setup() {
  const f = await fixture();
  active.push(f);
  await f.store.saveBoardWorkflow(f.board.id, FLOW);
  const coordinationPlans = new CoordinationPlans(f.app.hubs);
  const tools = productToolDefinitions(f.app, f.app.boards, undefined, { coordinationPlans, isProjectPlanner: session => (session as { id?: string }).id === 'planner-session' });
  const run = (name: string, args: Record<string, unknown>): Promise<any> => named(tools, name).execute(args, exec());
  const card = (title: string) => f.store.createTask({ projectId: f.project.id, title, description: '' });
  return { ...f, tools, run, card, coordinationPlans };
}

/** Context for every agent stage a card can reach, so only the shape under test is left to find. */
const contexts = (id: string) => ['work', 'review'].map(column => ({ task_id: id, column_id: column, prerequisites: [] as Array<{ task_id: string; column_id: string }>, unlock_context: 'Go.' }));

describe('validate and Start agree through the tools', () => {
  it('reports in an active plan what Start refuses after Stop, and names the limit it assumed', async () => {
    const f = await setup();
    const owner = await f.card('Owner'); const first = await f.card('First'); const late = await f.card('Late');
    const plan = await f.run('create_coordination_plan', { owner_task_id: owner.id });
    await f.run('patch_coordination_plan', { plan_id: plan.planId, expected_revision: 1, add_members: [first.id], upsert_gates: contexts(first.id) });
    await f.run('start_coordination_plan', { plan_id: plan.planId, expected_revision: 2, message: 'Start your work.', max_parallel: 3 });
    await f.run('patch_coordination_plan', { plan_id: plan.planId, expected_revision: 2, add_members: [late.id] });
    const during = await f.run('validate_coordination_plan', { plan_id: plan.planId });
    expect(during.ok).toBe(false);
    expect(during.assumedMaxParallel).toBe(3);
    expect(during.findings.map((finding: { code: string }) => finding.code)).toEqual(['missing-context', 'missing-context']);
    expect(during.members.map((member: { taskId: string }) => member.taskId)).toEqual([first.id, late.id]);
    await f.run('stop_coordination_plan', { plan_id: plan.planId });
    const after = await f.run('validate_coordination_plan', { plan_id: plan.planId });
    expect(after.findings).toEqual(during.findings);
    await expect(f.run('start_coordination_plan', { plan_id: plan.planId, expected_revision: 3, message: 'Go.' })).rejects.toThrow(/has no gate context/);
    const explicit = await f.run('validate_coordination_plan', { plan_id: plan.planId, max_parallel: 2 });
    expect(explicit.assumedMaxParallel).toBe(2);
  });

  it('agrees with Start about whether anybody can be woken at the same limit', async () => {
    const f = await setup();
    const owner = await f.card('Owner'); const only = await f.card('Only');
    const plan = await f.run('create_coordination_plan', { owner_task_id: owner.id });
    await f.run('patch_coordination_plan', { plan_id: plan.planId, expected_revision: 1, add_members: [only.id], upsert_gates: contexts(only.id) });
    expect((await f.run('validate_coordination_plan', { plan_id: plan.planId, max_parallel: 2 })).ok).toBe(true);
    const receipt = await f.run('start_coordination_plan', { plan_id: plan.planId, expected_revision: 2, message: 'Go.', max_parallel: 2 });
    expect(receipt.woken.map((member: { taskId: string }) => member.taskId)).toEqual([only.id]);
  });
});

describe('parallelism suggestions through the tool', () => {
  async function chained(f: Awaited<ReturnType<typeof setup>>, length: number) {
    const owner = await f.card('Owner');
    const cards: Array<{ id: string }> = [];
    for (let index = 0; index < length; index += 1) cards.push(await f.card('Card ' + index));
    const plan = await f.run('create_coordination_plan', { owner_task_id: owner.id });
    const gates = cards.flatMap((card, index) => contexts(card.id).map(gate => gate.column_id === 'work' && index > 0 ? { ...gate, prerequisites: [{ task_id: cards[index - 1]!.id, column_id: 'review' }] } : gate));
    await f.run('patch_coordination_plan', { plan_id: plan.planId, expected_revision: 1, add_members: cards.map(card => card.id), upsert_gates: gates });
    return plan.planId as string;
  }

  it('returns a question beside the findings and leaves ok and the findings untouched', async () => {
    const f = await setup();
    const planId = await chained(f, 6);
    const result = await f.run('validate_coordination_plan', { plan_id: planId, max_parallel: 6 });
    expect(result.ok).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.suggestions).toHaveLength(1);
    expect(result.suggestions[0]).toMatchObject({ code: 'limited-parallelism', criticalPath: 6, width: 1, limit: 6 });
    expect(result.suggestions[0].message.trim().endsWith('?')).toBe(true);
    expect(result.suggestions[0].links.length).toBeLessThanOrEqual(3);
    // The same plan still starts: a suggestion never blocks.
    const receipt = await f.run('start_coordination_plan', { plan_id: planId, expected_revision: 2, message: 'Go.', max_parallel: 6 });
    expect(receipt.woken).toHaveLength(1);
  });

  it('is absent for a small plan and for a wide one', async () => {
    const f = await setup();
    const small = await chained(f, 3);
    expect((await f.run('validate_coordination_plan', { plan_id: small, max_parallel: 6 })).suggestions).toBeUndefined();
    const owner = await f.card('Wide owner');
    const cards: Array<{ id: string }> = [];
    for (let index = 0; index < 6; index += 1) cards.push(await f.card('Wide ' + index));
    const wide = await f.run('create_coordination_plan', { owner_task_id: owner.id });
    await f.run('patch_coordination_plan', { plan_id: wide.planId, expected_revision: 1, add_members: cards.map(card => card.id), upsert_gates: cards.flatMap(card => contexts(card.id)) });
    expect((await f.run('validate_coordination_plan', { plan_id: wide.planId, max_parallel: 3 })).suggestions).toBeUndefined();
  });
});

describe('the summary says who can be woken and what the others wait for', () => {
  it('marks ready members and names the first missing milestone with a count of the others', async () => {
    const f = await setup();
    const owner = await f.card('Owner'); const free = await f.card('Free'); const one = await f.card('Waits for one'); const two = await f.card('Waits for two');
    const provider = await f.card('Provider'); const other = await f.card('Other provider');
    const plan = await f.run('create_coordination_plan', { owner_task_id: owner.id });
    const waits = (id: string, providers: Array<{ id: string }>) => contexts(id).map(gate => gate.column_id === 'work' ? { ...gate, prerequisites: providers.map(value => ({ task_id: value.id, column_id: 'review' })) } : gate);
    await f.run('patch_coordination_plan', { plan_id: plan.planId, expected_revision: 1, add_members: [free.id, one.id, two.id, provider.id, other.id], upsert_gates: [...contexts(free.id), ...waits(one.id, [provider]), ...waits(two.id, [provider, other]), ...contexts(provider.id), ...contexts(other.id)] });
    const summary = await f.run('get_coordination_plan', { plan_id: plan.planId });
    const line = (id: string) => summary.memberLines.find((entry: { taskId: string }) => entry.taskId === id);
    expect(line(free.id)).toMatchObject({ ready: true });
    expect(line(one.id).ready).toBeUndefined();
    expect(line(one.id)).toMatchObject({ blockedBy: { taskId: provider.id, stage: 'Review' } });
    expect(line(one.id).moreMissing).toBeUndefined();
    expect(line(two.id).ready).toBeUndefined();
    expect(line(two.id)).toMatchObject({ blockedBy: { taskId: provider.id, stage: 'Review' }, moreMissing: 1 });
    expect(summary.wakeReport).toBeDefined();
  });

  it('gives every unfinished line one of ready, blockedBy, or waitsFor, including an already woken member', async () => {
    const f = await setup();
    const owner = await f.card('Owner'); const woken = await f.card('Woken'); const paused = await f.card('Paused'); const done = await f.card('Done');
    const plan = await f.run('create_coordination_plan', { owner_task_id: owner.id });
    await f.run('patch_coordination_plan', { plan_id: plan.planId, expected_revision: 1, add_members: [woken.id, paused.id, done.id], upsert_gates: [...contexts(woken.id), ...contexts(paused.id), ...contexts(done.id)] });
    await f.run('start_coordination_plan', { plan_id: plan.planId, expected_revision: 2, message: 'Go.', max_parallel: 1 });
    await f.app.command({ type: 'task.autoMode', taskId: paused.id, enabled: true });
    await f.store.pauseTask(paused.id, 'Paused by the person');
    await f.coordinationPlans.finish(done.id);
    const summary = await f.run('get_coordination_plan', { plan_id: plan.planId });
    const line = (id: string) => summary.memberLines.find((entry: { taskId: string }) => entry.taskId === id);
    // The woken member is working in no stage the plan blocks: it is ready, not an unexplained blank.
    expect(line(woken.id).ready).toBe(true);
    expect(line(paused.id)).toMatchObject({ waitsFor: 'paused' });
    expect(line(paused.id).ready).toBeUndefined();
    expect(line(done.id).state).toBe('finished');
    expect(line(done.id).waitsFor).toBeUndefined();
    for (const entry of summary.memberLines) {
      if (entry.state === 'finished') continue;
      expect([entry.ready === true, entry.blockedBy !== undefined, entry.waitsFor !== undefined].filter(Boolean)).toHaveLength(1);
    }
  });

  async function blockedPlan(f: Awaited<ReturnType<typeof setup>>, count: number) {
    const owner = await f.card('Owner'); const root = await f.card('Root provider');
    const plan = await f.run('create_coordination_plan', { owner_task_id: owner.id });
    const members: Array<{ id: string }> = [root];
    const gates = [...contexts(root.id)];
    for (let index = 0; index < count - 1; index += 1) {
      const member = await f.card('Blocked member number ' + index + ' with a long descriptive title that must be truncated');
      members.push(member);
      gates.push(...contexts(member.id).map(gate => gate.column_id === 'work' ? { ...gate, prerequisites: [{ task_id: root.id, column_id: 'review' }] } : gate));
    }
    await f.run('patch_coordination_plan', { plan_id: plan.planId, expected_revision: 1, add_members: members.map(member => member.id), upsert_gates: gates });
    return plan.planId as string;
  }

  it('stays under 8 KB for 44 members that all wait, each line still naming its missing milestone', async () => {
    const f = await setup();
    const planId = await blockedPlan(f, 44);
    const summary = await f.run('get_coordination_plan', { plan_id: planId });
    expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThan(8 * 1024);
    expect(summary.memberLines).toHaveLength(44);
    expect(summary.memberLinesOmitted).toBeUndefined();
    expect(summary.memberLines.filter((entry: { blockedBy?: unknown }) => entry.blockedBy !== undefined)).toHaveLength(43);
  });

  it('keeps 100 waiting members inside the same budget by dropping titles and then lines, and says how many it left out', async () => {
    const f = await setup();
    const planId = await blockedPlan(f, 100);
    const summary = await f.run('get_coordination_plan', { plan_id: planId });
    // The member lines are bounded; the identifier list and the wake report still grow with the plan.
    expect(Buffer.byteLength(JSON.stringify(summary.memberLines))).toBeLessThan(5100);
    expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThan(14 * 1024);
    expect(summary.counts.members).toBe(100);
    expect(summary.members).toHaveLength(100);
    expect(summary.memberLines.length + (summary.memberLinesOmitted ?? 0)).toBe(100);
    expect(summary.wakeReport).toHaveLength(100);
    // The full read still lists every gate.
    const full = await f.run('get_coordination_plan', { plan_id: planId, include: 'full' });
    expect(full.gates).toHaveLength(200);
  });
});
