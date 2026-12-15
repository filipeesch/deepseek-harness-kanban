import { afterEach, describe, expect, it } from 'vitest';
import { QuestionIndex } from '../../src/questions/index.js';
import { projectTranscript, type TranscriptSender } from '../../src/domain/transcript.js';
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
    const startedAt = performance.now();
    const records = projectTranscript(SESSION, events, received);
    const projectionMs = performance.now() - startedAt;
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
});