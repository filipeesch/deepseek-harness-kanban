import { describe, expect, it, vi } from 'vitest';
import { QuestionIndex } from '../../src/questions/index.js';
import { foldQuestionRounds, projectTranscript, type TranscriptSender } from '../../src/domain/transcript.js';
import { questionIdForCall } from '../../src/shared/question-revision.js';
import { QuestionIndexOracle } from '../support/question-index-oracle.js';
import { REFERENCE_COUNTS, REFERENCE_LOG_SIZE, generateQuestionLog, referenceLog, type GeneratedEvent } from '../support/reference-log.js';

const SESSION = 'session-1';

function eventShape(event: GeneratedEvent): { type: string; seq: number; data: unknown } {
  return { type: event.type, seq: event.seq, data: event.data };
}

function roundsOf(index: { getRounds(sessionId?: string): unknown }): unknown {
  return index.getRounds(SESSION);
}

function serializedOf(index: { serialize(): unknown }): string {
  return JSON.stringify(index.serialize());
}

function received(source: Record<string, unknown>): TranscriptSender | undefined {
  return source.kind === 'task-message' ? { kind: 'card', taskId: 'task', sessionId: 'sender' } : undefined;
}

describe('question projection equivalence', () => {
  it('builds the deterministic reference log with the measured proportions', () => {
    const events = referenceLog('session-reference');
    expect(events).toHaveLength(REFERENCE_LOG_SIZE);
    expect(events.map(event => event.seq)).toEqual(Array.from({ length: REFERENCE_LOG_SIZE }, (_, index) => index + 1));
    const count = (type: string) => events.filter(event => event.type === type).length;
    expect(count('turn/start')).toBe(REFERENCE_COUNTS.turnStarts);
    expect(count('tool/call')).toBe(REFERENCE_COUNTS.calls);
    expect(count('tool/ptc-dispatch-start')).toBe(REFERENCE_COUNTS.nestedStarts);
    expect(count('turn/end')).toBe(REFERENCE_COUNTS.ends);
    expect(count('step/end')).toBe(REFERENCE_COUNTS.filler);
    expect(events.filter(event => event.type === 'user/message').length).toBe(REFERENCE_COUNTS.human);
    const pages = events.filter(event => {
      const data = event.data as { meta?: { kind?: string } };
      return data.meta?.kind === 'kanban.question-page';
    });
    expect(pages).toHaveLength(REFERENCE_COUNTS.questionPages);
  });

  it('projects the reference log identically in batch, per-event streaming, and the oracle', () => {
    const events = referenceLog(SESSION);
    const batch = new QuestionIndex();
    batch.applyAll(SESSION, events.map(eventShape));
    const stream = new QuestionIndex();
    for (const event of events) stream.apply(SESSION, eventShape(event));
    const oracle = new QuestionIndexOracle();
    for (const event of events) oracle.apply(SESSION, eventShape(event));
    expect(roundsOf(stream)).toEqual(roundsOf(oracle));
    expect(roundsOf(batch)).toEqual(roundsOf(oracle));
    expect(serializedOf(stream)).toBe(serializedOf(oracle));
    expect(serializedOf(batch)).toBe(serializedOf(oracle));
    const records = projectTranscript(SESSION, events, received);
    const oracleRecords = projectTranscript(SESSION, events, received, { rounds: oracle.getRounds(SESSION) });
    expect(records).toEqual(oracleRecords);
  });

  it('matches the oracle across generated logs with revisions, aborted turns, dismissals, and shuffled arrival', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      for (const options of [
        { seed, revisionTurns: [4, 6, 9], abortedTurns: [5, 8], pageEvery: 2 },
        { seed: seed + 10, revisionTurns: [3, 7], abortedTurns: [4], pageEvery: 3, shuffle: true },
        { seed: seed + 20, revisionTurns: [2, 5, 7], abortedTurns: [], pageEvery: 1, dismissFirstRound: true },
      ]) {
        const log = generateQuestionLog({ ...options, sessionId: SESSION });
        const batch = new QuestionIndex();
        batch.applyAll(SESSION, log.events.map(eventShape));
        const stream = new QuestionIndex();
        for (const event of log.events) stream.apply(SESSION, eventShape(event));
        const oracle = new QuestionIndexOracle();
        for (const event of log.events) oracle.apply(SESSION, eventShape(event));
        expect(projectTranscript(SESSION, log.events, received)).toEqual(
          projectTranscript(SESSION, log.events, received, { rounds: oracle.getRounds(SESSION) }),
        );
        expect(foldQuestionRounds(SESSION, log.events)).toEqual(oracle.getRounds(SESSION));
        if (log.dismissedTurns.length > 0) {
          const ids = log.dismissedTurns.map(turn => 'question-round:' + SESSION + ':' + turn);
          expect(batch.dismiss(SESSION, ids)).toBe(oracle.dismiss(SESSION, ids));
          expect(stream.dismiss(SESSION, ids)).toBe(log.dismissedTurns.length);
        }
        expect(roundsOf(batch)).toEqual(roundsOf(oracle));
        expect(roundsOf(stream)).toEqual(roundsOf(oracle));
        expect(serializedOf(batch)).toBe(serializedOf(oracle));
        expect(serializedOf(stream)).toBe(serializedOf(oracle));
      }
    }
  });

  it('skips the rebuild, revision bump, and notification for inert events above the admitted max', () => {
    const log = generateQuestionLog({ seed: 7, sessionId: SESSION, revisionTurns: [4], abortedTurns: [3], pageEvery: 2 });
    const index = new QuestionIndex();
    index.applyAll(SESSION, log.events.map(eventShape));
    const oracle = new QuestionIndexOracle();
    for (const event of log.events) oracle.apply(SESSION, eventShape(event));
    const beforeRounds = roundsOf(index);
    const beforeRevision = index.revisionOf(SESSION);
    const listener = vi.fn();
    index.subscribe(listener);
    const maxSeq = Math.max(...log.events.map(event => event.seq));
    const inertEvents: GeneratedEvent[] = [
      { type: 'tool/call', seq: maxSeq + 1, data: { turn: 99, step: 0, callId: 'inert-call', name: 'decision_request', arguments: '{}' } },
      { type: 'tool/ptc-dispatch-start', seq: maxSeq + 2, data: { rootCallId: 'inert-call', parentCallId: 'inert-call', subCallId: 'inert-call:ptc:0', name: 'decision_request', arguments: {} } },
      { type: 'user/message', seq: maxSeq + 3, data: { role: 'user', id: 'inert-human', source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] } },
      { type: 'turn/start', seq: maxSeq + 4, data: { turn: 100 } },
    ];
    for (const event of inertEvents) {
      expect(index.apply(SESSION, eventShape(event))).toBe(true);
    }
    // The oracle still produces the same rounds, and the new index never rebuilt or emitted.
    const oracleAll = new QuestionIndexOracle();
    for (const event of [...log.events, ...inertEvents]) oracleAll.apply(SESSION, eventShape(event));
    expect(roundsOf(index)).toBe(beforeRounds);
    expect(roundsOf(index)).toEqual(oracleAll.getRounds(SESSION));
    expect(index.revisionOf(SESSION)).toBe(beforeRevision);
    expect(listener).not.toHaveBeenCalled();
    // Admitted inert events remain in the persisted projection.
    const stored = index.serializeSession(SESSION)!;
    expect(stored.events.some(event => event.kind === 'call' && event.callId === 'inert-call')).toBe(true);
    expect(stored.events.some(event => event.kind === 'human' && event.seq === maxSeq + 3)).toBe(true);
  });

  it('always rebuilds and notifies for out-of-order and revision-relevant events', () => {
    const index = new QuestionIndex();
    const base = [
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'tool/call', seq: 2, data: { turn: 1, step: 0, callId: 'c1', name: 'decision_request', arguments: '{}' } },
      { type: 'tool/result', seq: 3, data: { turn: 1, step: 0, message: { role: 'tool', id: 'r1', source: { kind: 'tool', callId: 'c1' }, toolCallId: 'c1', content: [] }, meta: { kind: 'kanban.question-page', version: 1, page: { question: 'Q?', type: 'exclusive', options: [{ title: 'A', description: 'a' }, { title: 'B', description: 'b' }] } } } },
      { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
    ];
    index.applyAll(SESSION, base);
    const listener = vi.fn();
    index.subscribe(listener);
    const revisionBefore = index.revisionOf(SESSION);
    // An older call arrives out of order: it must rebuild even though its kind is inert.
    expect(index.apply(SESSION, { type: 'tool/call', seq: 0, data: { turn: 1, step: 0, callId: 'c0', name: 'decision_request', arguments: '{}' } })).toBe(true);
    expect(index.revisionOf(SESSION)).toBeGreaterThan(revisionBefore);
    expect(listener).toHaveBeenCalledTimes(1);
    const afterOutOfOrder = index.revisionOf(SESSION);
    // A revision request always rebuilds.
    const questionId = questionIdForCall('c1');
    const request = {
      type: 'user/message', seq: 5,
      data: { role: 'user', id: 'rev', source: { kind: 'user', rpcId: 'kanban.question-revision.v1:' + encodeURIComponent('question-round:' + SESSION + ':1') + ':' + encodeURIComponent(questionId) + ':0123456789abcdef' }, content: [{ type: 'text', text: 'revise' }] },
    };
    expect(index.apply(SESSION, request)).toBe(true);
    expect(index.revisionOf(SESSION)).toBeGreaterThan(afterOutOfOrder);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(index.openRevisions(SESSION)).toHaveLength(1);
  });

  it('admits a batch with one rebuild and one notification and returns the admitted count', () => {
    const index = new QuestionIndex();
    const listener = vi.fn();
    index.subscribe(listener);
    const events = [
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'tool/call', seq: 2, data: { turn: 1, step: 0, callId: 'c1', name: 'decision_request', arguments: '{}' } },
      { type: 'step/end', seq: 3, data: { turn: 1, step: 0 } },
      { type: 'tool/call', seq: 2, data: { turn: 1, step: 0, callId: 'duplicate', name: 'decision_request', arguments: '{}' } },
    ];
    expect(index.applyAll(SESSION, events)).toBe(2);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(index.revisionOf(SESSION)).toBe(1);
    expect(index.applyAll(SESSION, events)).toBe(0);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
