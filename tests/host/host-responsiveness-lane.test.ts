import { afterEach, describe, expect, it } from 'vitest';
import { QuestionIndex } from '../../src/questions/index.js';
import { projectTranscript, type TranscriptSender } from '../../src/domain/transcript.js';
import { foldConversationDigest } from '../../src/domain/conversation-digest.js';
import { QuestionIndexOracle } from '../support/question-index-oracle.js';
import { REFERENCE_LOG_SIZE, referenceLog } from '../support/reference-log.js';
import { fixture, taskWithConversation } from './helpers.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

const SESSION = 'session-reference';
function received(source: Record<string, unknown>): TranscriptSender | undefined {
  return source.kind === 'task-message' ? { kind: 'card', taskId: 'task', sessionId: 'sender' } : undefined;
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
    expect(JSON.stringify(index.serialize())).toBe(JSON.stringify(oracle.serialize()));
    expect(batch.getRounds(SESSION)).toEqual(oracle.getRounds(SESSION));
    expect(JSON.stringify(batch.serialize())).toBe(JSON.stringify(oracle.serialize()));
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
});