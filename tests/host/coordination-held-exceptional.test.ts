import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import { productToolDefinitions } from '../../src/host/tools.js';
import { TURN_ADVANCE_SETTLE_MS } from '../../src/host/turn-advance.js';
import { fixture, planWith, startPlan, RESTRICTED_WORKFLOW, taskWithConversation } from './helpers.js';
import { fillMissingContext } from '../support/coordination-context.js';

const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { vi.useRealTimers(); for (const f of active.splice(0)) await f.close(); });

describe('an exceptional declaration toward a gated destination', () => {
  it('places the card in the destination, holds its entry, and releases it once the milestone lands', async () => {
    let open = true;
    const f = await fixture({ turnBoundary: { boundary: () => open ? { openTurnStartSeq: 1, lastTurn: 3 } : { openTurnStartSeq: null, lastTurn: 3 } } });
    active.push(f);
    await f.store.saveBoardWorkflow(f.board.id, RESTRICTED_WORKFLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const provider = await f.app.createTask({ projectId: f.project.id, title: 'Provider', description: '' });
    const card = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Exceptional card', description: '' });
    // "review" is not a configured destination of the backlog stage, so reaching it is an exception.
    const plan = await planWith(f.store, { ownerTaskId: planner.id, members: [card.id], gates: [
      { taskId: card.id, columnId: 'review', prerequisites: [{ taskId: provider.id, columnId: 'done' }], unlockContext: 'Review once the provider is done.' },
    ] });
    await f.store.transact(draft => { fillMissingContext(draft, plan.id); });
    await startPlan(f.store, plan.id, f.store.coordinationPlan(plan.id)!.plan.revision);
    const session = card.sessionIds[0]!;
    const exec = { signal: new AbortController().signal, agent: { id: session }, deferContext: vi.fn(), concludeTurn: vi.fn() } as unknown as ToolRunContext;
    const set = productToolDefinitions(f.app).find(tool => tool.name === 'set_next_transition')!;
    const result = await set.execute({ column_id: 'review', reason: 'Requested by the user.', exception: true }, exec) as { armed?: boolean };
    expect(result.armed).toBe(true);
    vi.useFakeTimers();
    open = false;
    f.app.observe(session, { type: 'turn/end', seq: 2, data: { turn: 3, reason: { kind: 'completed' } } });
    await vi.advanceTimersByTimeAsync(TURN_ADVANCE_SETTLE_MS + 20);
    vi.useRealTimers();
    await expect.poll(() => f.store.requireTask(card.id).heldEntry?.columnId).toBe('review');
    // The card is in the destination; nothing was delivered and the milestone is not proven.
    expect(f.store.requireTask(card.id).columnId).toBe('review');
    expect(f.sessions.sent.filter(entry => entry.text.includes('Review carefully.'))).toHaveLength(0);
    await f.app.command({ type: 'task.move', taskId: provider.id, columnId: 'done', overrideTransition: true });
    await expect.poll(() => f.store.requireTask(card.id).heldEntry).toBeUndefined();
    await expect.poll(() => f.sessions.sent.filter(entry => entry.text.includes('Review carefully.')).length).toBe(1);
    expect(f.sessions.sent.filter(entry => entry.text.includes('Review once the provider is done.'))).toHaveLength(1);
  });
});
