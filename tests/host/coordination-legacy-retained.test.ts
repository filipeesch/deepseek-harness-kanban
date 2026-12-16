import { afterEach, describe, expect, it } from 'vitest';
import { fixture, taskWithConversation, planWith, startPlan } from './helpers.js';
import { fillMissingContext } from '../support/coordination-context.js';
import { HubStateSchema } from '../../src/domain/hub-schema.js';

const FLOW = [
  'name: Legacy flow',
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

const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { for (const f of active.splice(0)) await f.close(); });

describe('a request retained at its source before the upgrade', () => {
  it('keeps the former behavior until it releases, once, and never moves the card early', async () => {
    const f = await fixture();
    active.push(f);
    await f.store.setWorkflow(FLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const source = await f.app.createTask({ projectId: f.project.id, title: 'Source', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'done' }], unlockContext: 'Legacy paragraph.' }] });
    await startPlan(f.store, plan.id, plan.revision);
    // The shape an earlier version wrote: the request waits at the source with its hold.
    await f.store.transact(draft => {
      const task = draft.tasks.find(value => value.id === member.id)!;
      task.pendingTransition = {
        id: 'legacy-request', fromColumnId: 'backlog', columnId: 'apply', mode: 'move', status: 'waiting',
        sourceEntryId: task.stageEntry?.id,
        coordination: { planId: plan.id, gateId: plan.gates[0]!.id, planRevision: plan.revision, planState: 'active', missing: [{ prerequisiteId: plan.gates[0]!.prerequisites[0]!.id, taskId: source.id, stageIdentity: plan.gates[0]!.prerequisites[0]!.stage.stageIdentity }], at: new Date().toISOString() },
      };
    });
    expect(HubStateSchema.safeParse(structuredClone(f.hubs.requireHub(f.hubs.defaultHubId()))).success).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 60));
    // Still retained at the source: no marker was written and nothing moved.
    expect(f.store.requireTask(member.id).columnId).toBe('backlog');
    expect(f.store.requireTask(member.id).heldEntry).toBeUndefined();
    expect(f.sessions.sent).toHaveLength(0);
    // The milestone lands: the same request places the card once and records one release.
    await f.app.command({ type: 'task.move', taskId: source.id, columnId: 'done' });
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('apply');
    expect(f.store.requireTask(member.id).heldEntry).toBeUndefined();
    const releases = (f.hubs.requireHub(f.hubs.defaultHubId()).coordination?.releases ?? []).filter(release => release.taskId === member.id);
    expect(releases).toHaveLength(1);
    expect(releases[0]).toMatchObject({ paragraph: 'Legacy paragraph.' });
  });
});
