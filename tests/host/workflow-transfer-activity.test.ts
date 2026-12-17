import { describe, expect, it } from 'vitest';
import type { ConversationBlocker, ConversationIdleReport } from '../../src/shared/conversation-idle.js';
import type { HubTask } from '../../src/shared/types.js';
import { recordActivityReasons, taskActivityReasons, type ConversationActivityPort } from '../../src/host/workflow-transfer/activity.js';

const NOW = '2026-11-20T10:00:00.000Z';
const task = (extra: Partial<HubTask> = {}): HubTask => ({
  id: 't1', boardId: 'b1', projectId: 'p1', title: 'Task', description: '', columnId: 'todo', position: 0,
  sessionIds: [], closedSessionIds: [], effectiveCwd: '/repo', worktree: null, operation: null, createdAt: NOW, updatedAt: NOW, ...extra,
});
const report = (...blockers: ConversationBlocker[]): ConversationIdleReport => ({ idle: blockers.length === 0, blockers });
const withReports = (reports: Record<string, ConversationIdleReport | Error>): ConversationActivityPort => ({
  isIdle: async () => { throw new Error('the report is preferred when the host offers one'); },
  idleReport: async id => { const value = reports[id]; if (value instanceof Error) throw value; return value ?? report(); },
});

describe('what the task record says', () => {
  it('is quiet for a task with nothing in flight', () => {
    expect(recordActivityReasons(task())).toEqual([]);
  });

  it('reports each kind of work a record can hold, once each', () => {
    expect(recordActivityReasons(task({ operation: { id: 'o' } as never }))).toEqual(['checkout-operation']);
    expect(recordActivityReasons(task({ pendingTransition: { id: 'p' } as never }))).toEqual(['pending-transition']);
    expect(recordActivityReasons(task({ scripted: { executionId: 'e' } as never }))).toEqual(['scripted']);
    expect(recordActivityReasons(task({ scriptedHandoff: { id: 'h' } as never }))).toEqual(['scripted']);
    expect(recordActivityReasons(task({ firstStart: { status: 'pending' } as never }))).toEqual(['first-start']);
    expect(recordActivityReasons(task({ deferredFirstStart: { planId: 'p' } as never }))).toEqual(['first-start']);
  });

  it('counts a message held for a later stage and an entry a plan holds back, since an import would drop both', () => {
    expect(recordActivityReasons(task({ heldMessages: [{ id: 'm', fromSessionId: 's', columnId: 'done', body: 'later', at: NOW }] }))).toEqual(['held-message']);
    expect(recordActivityReasons(task({ heldEntry: { entryId: 'e', columnId: 'todo' } as never }))).toEqual(['held-entry']);
    expect(recordActivityReasons(task({ heldMessages: [] }))).toEqual([]);
  });

  it('does not count a first start that already settled', () => {
    expect(recordActivityReasons(task({ firstStart: { status: 'dispatched' } as never }))).toEqual([]);
    expect(recordActivityReasons(task({ firstStart: { status: 'failed' } as never }))).toEqual([]);
  });
});

describe('what the open conversations say', () => {
  it('maps each running family to its own reason', async () => {
    const sessions = withReports({
      a: report({ family: 'turn' }), b: report({ family: 'inbox' }), c: report({ family: 'subagent' }),
      d: report({ family: 'job', label: 'build' }), e: report({ family: 'schedule', label: 'nightly' }),
    });
    expect(await taskActivityReasons(task({ sessionIds: ['a'] }), sessions)).toEqual(['turn']);
    expect(await taskActivityReasons(task({ sessionIds: ['b'] }), sessions)).toEqual(['turn']);
    expect(await taskActivityReasons(task({ sessionIds: ['c'] }), sessions)).toEqual(['subagent']);
    expect(await taskActivityReasons(task({ sessionIds: ['d'] }), sessions)).toEqual(['job']);
    expect(await taskActivityReasons(task({ sessionIds: ['e'] }), sessions)).toEqual(['job']);
  });

  it('treats a conversation parked on a question or an approval as stable, since the person is the one it waits for', async () => {
    const sessions = withReports({ q: report({ family: 'question' }), a: report({ family: 'approval' }) });
    expect(await taskActivityReasons(task({ sessionIds: ['q', 'a'] }), sessions)).toEqual([]);
  });

  it('still reports the running work of a conversation that is also parked on a question', async () => {
    const sessions = withReports({ both: report({ family: 'question' }, { family: 'turn' }) });
    expect(await taskActivityReasons(task({ sessionIds: ['both'] }), sessions)).toEqual(['turn']);
  });

  it('fails closed as a running turn when a conversation cannot be read', async () => {
    const sessions = withReports({ broken: new Error('the log is unreadable') });
    expect(await taskActivityReasons(task({ sessionIds: ['broken'] }), sessions)).toEqual(['turn']);
  });

  it('fails closed when a report says busy without naming why', async () => {
    const sessions: ConversationActivityPort = { isIdle: async () => true, idleReport: async () => ({ idle: false, blockers: [] }) };
    expect(await taskActivityReasons(task({ sessionIds: ['x'] }), sessions)).toEqual(['turn']);
  });

  it('merges the record and every open conversation without repeating a reason', async () => {
    const sessions = withReports({ a: report({ family: 'turn' }), b: report({ family: 'turn' }, { family: 'subagent' }) });
    const reasons = await taskActivityReasons(task({ sessionIds: ['a', 'b'], operation: { id: 'o' } as never, scripted: { executionId: 'e' } as never }), sessions);
    expect([...reasons].sort()).toEqual(['checkout-operation', 'scripted', 'subagent', 'turn']);
  });

  it('ignores closed conversations, which can never run again', async () => {
    const sessions = withReports({ closed: report({ family: 'turn' }) });
    expect(await taskActivityReasons(task({ sessionIds: [], closedSessionIds: ['closed'] }), sessions)).toEqual([]);
  });

  it('falls back to the plain idle answer on a host without a report', async () => {
    const busy: ConversationActivityPort = { isIdle: async id => id !== 'busy' };
    expect(await taskActivityReasons(task({ sessionIds: ['busy'] }), busy)).toEqual(['turn']);
    expect(await taskActivityReasons(task({ sessionIds: ['calm'] }), busy)).toEqual([]);
    const broken: ConversationActivityPort = { isIdle: async () => { throw new Error('host unavailable'); } };
    expect(await taskActivityReasons(task({ sessionIds: ['x'] }), broken)).toEqual(['turn']);
  });
});
