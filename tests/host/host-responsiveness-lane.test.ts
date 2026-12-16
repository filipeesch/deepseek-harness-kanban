import { afterEach, describe, expect, it } from 'vitest';
import { QuestionIndex } from '../../src/questions/index.js';
import { projectTranscript, type TranscriptSender } from '../../src/domain/transcript.js';
import { foldConversationDigest } from '../../src/domain/conversation-digest.js';
import { CoordinationPlans } from '../../src/host/coordination.js';
import type { TaskMessageDeliveryPort } from '../../src/shared/ports.js';
import { QuestionIndexOracle } from '../support/question-index-oracle.js';
import { countStructuredClones, freezeStoredState, isHubClone } from '../support/repository-view-guards.js';
import { REFERENCE_LOG_SIZE, referenceLog } from '../support/reference-log.js';
import { fixture, planWith, taskWithConversation } from './helpers.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

const SESSION = 'session-reference';
function received(source: Record<string, unknown>): TranscriptSender | undefined {
  return source.kind === 'task-message' ? { kind: 'card', taskId: 'task', sessionId: 'sender' } : undefined;
}


const WAKE_FLOW = [
  'name: Lane wake flow',
  'initial_column: backlog',
  'columns:',
  '  - id: backlog',
  '    label: Backlog',
  '    allowed_transitions: [apply]',
  '  - id: apply',
  '    label: Apply',
  '    on_enter_prompt: Apply the change.',
  '    allowed_transitions: [done]',
  '  - id: done',
  '    label: Done',
  '    allowed_transitions: []',
  '',
].join('\n');

async function coordinationLaneFixture() {
  const sent: Array<{ sessionId: string; requestId: string }> = [];
  const delivery: TaskMessageDeliveryPort = {
    async deliver(sessionId, value) { sent.push({ sessionId, requestId: value.requestId }); },
  };
  const f = await fixture({ taskMessageDelivery: delivery });
  cleanups.push(async () => { await f.close(); });
  await f.store.setWorkflow(WAKE_FLOW);
  const owner = await f.store.createTask({ projectId: f.project.id, title: 'Owner', description: '' });
  const memberIds: string[] = [];
  for (let index = 0; index < 45; index += 1) {
    const task = await f.store.createTask({ projectId: f.project.id, title: 'Member ' + index, description: '' });
    memberIds.push(task.id);
  }
  const filler = Array.from({ length: 150 - 1 - memberIds.length }, (_, index) => ({
    id: 'filler-' + index,
    boardId: f.board.id,
    projectId: f.project.id,
    title: 'Filler ' + index,
    description: '',
    columnId: 'backlog',
    position: 46 + index,
    sessionIds: [],
    closedSessionIds: [],
    effectiveCwd: f.projectPath,
    worktree: null,
    operation: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    stageEntry: { id: 'filler-entry-' + index, columnId: 'backlog', stageIdentity: 'backlog', enteredAt: '2026-01-01T00:00:00.000Z' },
  }));
  await f.store.transact(draft => { draft.tasks.push(...filler); });
  expect(f.hubs.requireHub(f.hub.id).tasks).toHaveLength(150);
  const plan = await planWith(f.store, { ownerTaskId: owner.id, members: memberIds });
  const plans = new CoordinationPlans(f.app.hubs, { nativeBusy: taskId => f.app.pendingUserBusy(taskId) });
  await plans.start(plan.id, { expectedRevision: plan.revision, message: 'Begin.', maxParallel: 1 });
  await expect.poll(() => sent.length).toBe(1);
  await expect.poll(() => (f.store.coordinationPlan(plan.id)?.plan.lastActive?.wakes ?? []).every(wake => wake.confirmed)).toBe(true);
  freezeStoredState(f.hubs);
  return { f, memberIds };
}

describe('host responsiveness fixture lane', () => {
  it('projects the reference log under budget with several active conversations', async () => {
    const f = await fixture();
    cleanups.push(async () => { await f.close(); });
    // Six active task conversations, each with an admitted event, while the reference log is projected.
    const conversations = await Promise.all(Array.from({ length: 6 }, (_, index) => taskWithConversation(f.app, {
      projectId: f.project.id, boardId: f.board.id, title: 'Active ' + index, description: '',
    })));
    for (const [index, task] of conversations.entries()) {
      const sessionId = task.sessionIds[0]!;
      f.app.observe(sessionId, { type: 'turn/start', seq: 1, data: { turn: 1 } });
      f.app.observe(sessionId, { type: 'tool/call', seq: 2, data: { turn: 1, step: 0, callId: 'conversation-' + index, name: 'decision_request', arguments: '{}' } });
    }
    const events = referenceLog(SESSION);
    expect(events).toHaveLength(REFERENCE_LOG_SIZE);
    const startedAt = process.cpuUsage();
    const records = projectTranscript(SESSION, events, received);
    const projectionCpu = process.cpuUsage(startedAt);
    const projectionMs = (projectionCpu.user + projectionCpu.system) / 1000;
    expect(records.length).toBeGreaterThan(0);
    expect(f.app.hostMetrics().work.work['question-apply'].count).toBeGreaterThanOrEqual(12);
    expect(projectionMs).toBeLessThan(100);

    const index = new QuestionIndex();
    let admitted = 0;
    let worstApplyMs = 0;
    const applyStarted = performance.now();
    for (const event of events) {
      const singleStarted = performance.now();
      const changed = index.apply(SESSION, event);
      const singleMs = performance.now() - singleStarted;
      if (singleMs > worstApplyMs) worstApplyMs = singleMs;
      if (changed) admitted += 1;
    }
    const applyMs = performance.now() - applyStarted;
    expect(admitted).toBeGreaterThan(0);
    expect(applyMs / events.length).toBeLessThan(2);
    expect(applyMs / admitted).toBeLessThan(2);
    expect(worstApplyMs).toBeLessThan(50);

    const batch = new QuestionIndex();
    const batchStarted = performance.now();
    const batchAdmitted = batch.applyAll(SESSION, events);
    const batchMs = performance.now() - batchStarted;
    expect(batchAdmitted).toBe(admitted);
    expect(batchMs).toBeLessThan(100);

    // The corrected projection equals the previous per-event algorithm on the same log.
    const oracle = new QuestionIndexOracle();
    for (const event of events) oracle.apply(SESSION, event);
    expect(index.getRounds(SESSION)).toEqual(oracle.getRounds(SESSION));
    expect(JSON.stringify(index.serialize())).toBe(JSON.stringify(batch.serialize()));
    expect(batch.getRounds(SESSION)).toEqual(oracle.getRounds(SESSION));
    expect(new QuestionIndex(index.serialize()).getRounds(SESSION)).toEqual(new QuestionIndex(oracle.serialize()).getRounds(SESSION));
    expect(records).toEqual(projectTranscript(SESSION, events, received, { rounds: oracle.getRounds(SESSION) }));
  }, 30_000);

  it('projects the reference log digest under budget with linear growth and its own work kind', async () => {
    const f = await fixture();
    cleanups.push(async () => { await f.close(); });
    const events = referenceLog(SESSION);
    expect(events).toHaveLength(REFERENCE_LOG_SIZE);
    const startedAt = process.cpuUsage();
    const digest = f.app.workMetrics.time('digest-project', () => foldConversationDigest(events, { maxTurns: 50, matches: ['decision_request', 'workflow'] }));
    const digestCpu = process.cpuUsage(startedAt);
    const digestMs = (digestCpu.user + digestCpu.system) / 1000;
    expect(digest.turnsTotal).toBeGreaterThan(0);
    expect(digestMs).toBeLessThan(50);
    const diagnostic = f.app.hostMetrics().work.work['digest-project'];
    expect(diagnostic.count).toBeGreaterThanOrEqual(1);
    expect(diagnostic.latestMs).toBeGreaterThanOrEqual(0);
    const doubled = [
      ...events,
      ...events.map(event => {
        const source = event.data;
        const copy = typeof source === 'object' && source !== null && !Array.isArray(source)
          ? { ...(source as Record<string, unknown>) }
          : source;
        if (typeof copy === 'object' && copy !== null && !Array.isArray(copy)) {
          const values = copy as Record<string, unknown>;
          if (typeof values.turn === 'number') values.turn += 1_000;
          for (const key of ['callId', 'subCallId', 'rootCallId', 'parentCallId']) {
            if (typeof values[key] === 'string') values[key] = values[key] + ':copy';
          }
        }
        return { ...event, seq: event.seq + REFERENCE_LOG_SIZE, data: copy };
      }),
    ];
    const best = (input: readonly unknown[]): number => {
      let shortest = Number.POSITIVE_INFINITY;
      for (let run = 0; run < 5; run += 1) {
        const start = process.cpuUsage();
        f.app.workMetrics.time('digest-project', () => foldConversationDigest(input, { maxTurns: 50, matches: ['decision_request', 'workflow'] }));
        const used = process.cpuUsage(start);
        shortest = Math.min(shortest, (used.user + used.system) / 1000);
      }
      return shortest;
    };
    const singleMs = best(events);
    const doubledMs = best(doubled);
    expect(doubledMs).toBeLessThanOrEqual(singleMs * 2 + 10);
  }, 30_000);

  it('clips five thousand human messages, three thousand tool names, and three thousand routes linearly', async () => {
    const f = await fixture();
    cleanups.push(async () => { await f.close(); });
    const workload = (scale: number): unknown[] => {
      const humans = 5_000 * scale;
      const toolNames = 3_000 * scale;
      const routes = 3_000 * scale;
      const events: unknown[] = [{ type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } }];
      let seq = 2;
      for (let index = 0; index < humans; index += 1) {
        events.push({ type: 'user/message', seq: seq++, time: seq, data: { id: 'human-' + index, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Human prompt ' + index + ' ' + 'h'.repeat(160) }] } });
      }
      for (let index = 0; index < toolNames; index += 1) {
        events.push({ type: 'tool/call', seq: seq++, time: seq, data: { turn: 1, step: 1, callId: 'call-' + index, name: 'tool-' + index, arguments: '{}' } });
      }
      for (let index = 0; index < routes; index += 1) {
        events.push({ type: 'tool/call', seq: seq++, time: seq, data: { turn: 1, step: 1, callId: 'route-' + index, name: 'set_next_transition', arguments: JSON.stringify({ column_id: 'stage-' + (index % 7), reason: 'Route reason ' + index + ' ' + 'r'.repeat(120) }) } });
      }
      events.push({ type: 'turn/end', seq: seq++, time: seq, data: { turn: 1, reason: { kind: 'completed' } } });
      return events;
    };
    const singleEvents = workload(1);
    const doubledEvents = workload(2);
    const foldCpu = (events: readonly unknown[]): { ms: number; digest: ReturnType<typeof foldConversationDigest> } => {
      let shortest = Number.POSITIVE_INFINITY;
      let digest = foldConversationDigest(events);
      for (let run = 0; run < 3; run += 1) {
        const start = process.cpuUsage();
        digest = f.app.workMetrics.time('digest-project', () => foldConversationDigest(events));
        const used = process.cpuUsage(start);
        shortest = Math.min(shortest, (used.user + used.system) / 1000);
      }
      return { ms: shortest, digest };
    };
    const single = foldCpu(singleEvents);
    expect(single.ms).toBeLessThan(50);
    expect(JSON.stringify(single.digest, null, 2).length).toBeLessThanOrEqual(7600);
    expect(single.digest.humanMessages.length + single.digest.humanMessagesOmitted).toBe(5_000);
    expect(single.digest.routes.length + single.digest.routesOmitted).toBe(3_000);
    expect(Object.keys(single.digest.calls).length + single.digest.callsOmitted).toBe(3_001);
    expect(single.digest.humanMessages.length).toBeGreaterThan(0);
    expect(single.digest.routes.length).toBeGreaterThan(0);
    expect(single.digest.humanMessages.at(-1)?.excerpt.startsWith('Human prompt 4999')).toBe(true);
    expect(single.digest.routes.at(-1)?.reason?.startsWith('Route reason 2999')).toBe(true);
    const doubled = foldCpu(doubledEvents);
    expect(doubled.ms).toBeLessThanOrEqual(single.ms * 2 + 10);
    expect(JSON.stringify(doubled.digest, null, 2).length).toBeLessThanOrEqual(7600);
    expect(doubled.digest.humanMessages.length + doubled.digest.humanMessagesOmitted).toBe(10_000);
    expect(doubled.digest.routes.length + doubled.digest.routesOmitted).toBe(6_000);
  }, 30_000);

  it('runs a 45-member coordination pass over a frozen 150-task Hub with no Hub copy and under 50 ms', async () => {
    const { f, memberIds } = await coordinationLaneFixture();
    const counter = countStructuredClones();
    let busy: boolean;
    try {
      busy = await f.app.pendingUserBusy(memberIds[0]!);
    } finally { counter.restore(); }
    expect(busy).toBe(false);
    expect(counter.calls.filter(call => isHubClone(call.value))).toHaveLength(0);

    const revision = f.hubs.revision();
    const internal = f.app as unknown as { coordinationPass(): void; coordinationRuns: Map<string, Promise<void>> };
    const passCounter = countStructuredClones();
    let elapsed = 0;
    try {
      const started = performance.now();
      internal.coordinationPass();
      await Promise.all([...internal.coordinationRuns.values()]);
      elapsed = performance.now() - started;
    } finally { passCounter.restore(); }
    expect(passCounter.calls.filter(call => isHubClone(call.value))).toHaveLength(0);
    expect(elapsed).toBeLessThan(50);
    expect(f.hubs.revision()).toBe(revision);
  });

});