import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { productToolDefinitions } from '../../src/host/tools.js';
import { fixture, planWith, startPlan, taskWithConversation } from './helpers.js';
import { fillMissingContext } from '../support/coordination-context.js';

const WORKFLOW = [
  'name: Held receipts',
  'initial_column: queue',
  'columns:',
  '  - id: queue',
  '    label: Queue',
  '    allowed_transitions: [work, done]',
  '  - id: work',
  '    label: Work',
  '    on_enter_prompt: |',
  '      Do the work.',
  '    allowed_transitions: [done]',
  '  - id: done',
  '    label: Done',
  '    allowed_transitions: []',
  '',
].join('\n');

const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { for (const value of active.splice(0)) await value.close(); });

async function setup() {
  const f = await fixture();
  active.push(f);
  await f.store.setWorkflow(WORKFLOW);
  const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
  const provider = await f.app.createTask({ projectId: f.project.id, title: 'Provider', description: '' });
  const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
  const plan = await planWith(f.store, { ownerTaskId: planner.id, members: [member.id], gates: [
    { taskId: member.id, columnId: 'work', prerequisites: [{ taskId: provider.id, columnId: 'done' }], unlockContext: 'Wait for the provider.' },
    { taskId: member.id, columnId: 'done', prerequisites: [], unlockContext: 'Wrap up.' },
  ] });
  await startPlan(f.store, plan.id, plan.revision);
  const tools = productToolDefinitions(f.app);
  const named = (name: string): ToolDefinition => tools.find(value => value.name === name)!;
  const exec = () => ({ signal: new AbortController().signal, agent: { id: member.sessionIds[0]! }, deferContext: vi.fn(), concludeTurn: vi.fn() } as unknown as ToolRunContext);
  return { ...f, planner, provider, member, plan, named, exec };
}

describe('transition receipts for a plan gate', () => {
  it('says a future gate will hold the entry in the destination, never at the current stage', async () => {
    const f = await setup();
    // Listing reports a gate only as a real hold; the declaration is what reports a future one.
    const view = await f.named('list_allowed_transitions').execute({ destination_id: 'work' }, f.exec()) as { coordination?: unknown };
    expect(view.coordination).toBeUndefined();
    const declared = await f.named('set_next_transition').execute({ column_id: 'work', reason: 'Start the work.' }, f.exec()) as { coordinationGate?: { status: string; entry: string } };
    expect(declared.coordinationGate).toMatchObject({ status: 'future', entry: 'held-in-destination' });
    // The declaration never moves the card or delivers anything.
    expect(f.store.requireTask(f.member.id).columnId).toBe('queue');
    expect(f.sessions.sent).toHaveLength(0);
  });

  it('reports the held entry of a card that already sits in its destination', async () => {
    const f = await setup();
    await f.store.transact(draft => { fillMissingContext(draft, f.plan.id); });
    await f.app.command({ type: 'task.recordTransition', taskId: f.member.id, columnId: 'work', reason: 'Go.' });
    vi.useFakeTimers();
    try {
      f.app.observe(f.member.sessionIds[0]!, { type: 'turn/end', seq: 1, data: { turn: 1, reason: { kind: 'completed' } } } as never);
      await vi.advanceTimersByTimeAsync(1200);
    } finally { vi.useRealTimers(); }
    await expect.poll(() => f.store.requireTask(f.member.id).heldEntry?.columnId).toBe('work');
    const view = await f.named('list_allowed_transitions').execute({}, f.exec()) as { coordination?: { gateId: string; destinationStageId?: string; missing: Array<{ taskTitle?: string }> } };
    expect(view.coordination).toMatchObject({ gateId: f.plan.gates[0]!.id, destinationStageId: 'work' });
    expect(view.coordination?.missing[0]?.taskTitle).toBe('Provider');
  });

  it('states the rule in the tool declarations', async () => {
    const f = await setup();
    expect(f.named('list_allowed_transitions').description).toContain('moves there at once');
    expect(f.named('set_next_transition').description).toContain('does not keep the task in its current stage');
  });
});
