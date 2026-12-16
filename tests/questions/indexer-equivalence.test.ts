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
    // The compacted record of the shipped index equals the batch projection, and
    // reloading it derives the same rounds as reloading the oracle's full record.
    expect(serializedOf(stream)).toBe(serializedOf(batch));
    expect(roundsOf(new QuestionIndex(stream.serialize()))).toEqual(roundsOf(new QuestionIndex(oracle.serialize())));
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
        expect(serializedOf(batch)).toBe(serializedOf(stream));
        expect(roundsOf(new QuestionIndex(stream.serialize()))).toEqual(roundsOf(new QuestionIndex(oracle.serialize())));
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

import { compactQuestionEvents, type ProjectionEvent } from '../../src/questions/indexer.js';
import { call, end, human, ptcResult, ptcStart, result, revisionRequest, revisionResult, turnStart } from './fixtures.js';

function projectEvents(events: ReadonlyArray<{ type: string; seq: number; data: unknown }>, dismissTurns: readonly number[] = []) {
  const index = new QuestionIndex();
  const oracle = new QuestionIndexOracle();
  for (const event of events) { index.apply(SESSION, event); oracle.apply(SESSION, event); }
  if (dismissTurns.length > 0) {
    const ids = dismissTurns.map(turn => 'question-round:' + SESSION + ':' + turn);
    expect(index.dismiss(SESSION, ids)).toBe(oracle.dismiss(SESSION, ids));
  }
  const fullRecord = oracle.serializeSession(SESSION);
  const compactedRecord = index.serializeSession(SESSION);
  const loaded = (record: typeof fullRecord) => {
    const value = new QuestionIndex();
    if (record !== undefined) value.restoreSession(record);
    return value;
  };
  return { index, fullRecord, compactedRecord, fullLoaded: loaded(fullRecord), compactedLoaded: loaded(compactedRecord) };
}

describe('compacted durable question projection', () => {
  it('keeps revision evidence whole and derives the same rounds and revision state', () => {
    const questionId = questionIdForCall('q1');
    const events = [
      turnStart(1, 1), call(2, 1, 'q1'), result(3, 1, 'q1'), end(4, 1),
      turnStart(5, 2), call(6, 2, 'unused'), call(7, 2, 'revision-call'),
      revisionRequest(8, 'question-round:' + SESSION + ':1', questionId),
      revisionResult(9, 2, 'revision-call', questionId, { question: 'Changed wording?', type: 'freetext' }),
      end(10, 2),
    ];
    const projected = projectEvents(events);
    // A revision request keeps every call event, including the unreferenced one.
    expect(projected.compactedRecord?.events.some(event => event.kind === 'call' && event.callId === 'unused')).toBe(true);
    expect(projected.compactedLoaded.getRounds(SESSION)).toEqual(projected.fullLoaded.getRounds(SESSION));
    expect(projected.compactedLoaded.getRounds(SESSION)[0]?.revision).toMatchObject({ status: 'updated', changed: [{ requiresNewAnswer: true }] });
  });

  it('keeps the root call and nested start a PTC page names and drops an unrelated ended call', () => {
    const events = [
      call(1, 1, 'unused'),
      call(2, 1, 'root', 'run_code'),
      ptcStart(3, 'root', 'nested'),
      ptcResult(4, 'root', 'nested'),
      end(5, 1),
    ];
    const projected = projectEvents(events);
    const kinds = projected.compactedRecord?.events.map(event => event.kind === 'call' ? 'call:' + event.callId : event.kind === 'ptc-start' ? 'ptc-start:' + event.callId : event.kind);
    expect(kinds).toEqual(['call:root', 'ptc-start:nested', 'ptc-page', 'end']);
    expect(projected.compactedLoaded.getRounds(SESSION)).toEqual(projected.fullLoaded.getRounds(SESSION));
  });

  it('keeps a call in flight and drops calls of ended turns without pages', () => {
    const inFlight = projectEvents([call(1, 1, 'pending')]);
    expect(inFlight.compactedRecord?.events.some(event => event.kind === 'call' && event.callId === 'pending')).toBe(true);
    expect(inFlight.compactedLoaded.getRounds(SESSION)).toEqual(inFlight.fullLoaded.getRounds(SESSION));
    const finished = projectEvents([call(1, 1, 'unused'), end(2, 1)]);
    expect(finished.compactedRecord?.events.some(event => event.kind === 'call')).toBe(false);
    expect(finished.compactedLoaded.getRounds(SESSION)).toEqual(finished.fullLoaded.getRounds(SESSION));
    // A record with only an unreferenced nested start has nothing left to store.
    const onlyStart = projectEvents([ptcStart(1, 'root', 'nested')]);
    expect(onlyStart.compactedRecord).toBeUndefined();
  });

  it('keeps a dismissed turn retired and prunes its unreferenced calls', () => {
    const events = [
      call(1, 1, 'first'), result(2, 1, 'first'), end(3, 1),
      call(4, 2, 'second'), result(5, 2, 'second'), end(6, 2),
    ];
    const projected = projectEvents(events, [1]);
    expect(projected.compactedRecord?.dismissedTurns).toEqual([1]);
    expect(projected.compactedRecord?.events.some(event => event.kind === 'call' && event.turn === 1)).toBe(false);
    expect(projected.compactedRecord?.events.some(event => event.kind === 'native-page' && event.turn === 1)).toBe(false);
    expect(projected.compactedLoaded.getRounds(SESSION)).toEqual(projected.fullLoaded.getRounds(SESSION));
  });

  it('keeps legacy records without turn starts equivalent through a revision request', () => {
    const questionId = questionIdForCall('q1');
    const events = [
      call(1, 1, 'q1'), result(2, 1, 'q1'), end(3, 1),
      revisionRequest(4, 'question-round:' + SESSION + ':1', questionId),
      call(5, 2, 'revision-call'),
      revisionResult(6, 2, 'revision-call', questionId, { question: 'Changed wording?', type: 'freetext' }),
      end(7, 2),
    ];
    const projected = projectEvents(events);
    expect(projected.fullLoaded.getRounds(SESSION)[0]?.revision).toMatchObject({ status: 'updated', responseTurn: 2 });
    expect(projected.compactedLoaded.getRounds(SESSION)).toEqual(projected.fullLoaded.getRounds(SESSION));
    expect(projected.compactedRecord?.events.some(event => event.kind === 'turn-start')).toBe(false);
  });

  it('keeps a legacy record without turn starts and without revisions equivalent', () => {
    const events = [call(1, 1, 'q1'), result(2, 1, 'q1'), end(3, 1), call(4, 2, 'later'), human(5)];
    const projected = projectEvents(events);
    expect(projected.compactedLoaded.getRounds(SESSION)).toEqual(projected.fullLoaded.getRounds(SESSION));
  });

  it('replays the canonical history to reconstruct dropped events with the same state', () => {
    const log = generateQuestionLog({ seed: 7, sessionId: SESSION, revisionTurns: [], abortedTurns: [3], nestedPerCall: 0, pageEvery: 3 });
    const events = log.events.map(eventShape);
    const index = new QuestionIndex();
    index.applyAll(SESSION, events);
    const record = index.serializeSession(SESSION)!;
    const dropped = log.events
      .filter(event => event.type === 'tool/call')
      .map(event => (event.data as { callId?: string }).callId)
      .filter((callId): callId is string => callId !== undefined)
      .filter(callId => !record.events.some(event => event.kind === 'call' && event.callId === callId));
    expect(dropped.length).toBeGreaterThan(0);
    const fresh = new QuestionIndex();
    fresh.restoreSession(record);
    expect(fresh.turnOfCall(SESSION, dropped[0]!)).toBeUndefined();
    fresh.applyAll(SESSION, events);
    expect(fresh.turnOfCall(SESSION, dropped[0]!)).toBe(index.turnOfCall(SESSION, dropped[0]!));
    expect(fresh.getRounds(SESSION)).toEqual(index.getRounds(SESSION));
    expect(fresh.serializeSession(SESSION)).toEqual(record);
  });

  it('compacts a 7,864-event record within the 50 ms budget', () => {
    const events: ProjectionEvent[] = [];
    let seq = 1;
    for (let turn = 1; turn <= 1000; turn += 1) {
      for (let index = 0; index < 5; index += 1) events.push({ kind: 'call', seq: seq++, turn, callId: 'turn-' + turn + '-call-' + index, name: 'decision_request' });
      events.push({ kind: 'end', seq: seq++, turn, completed: true });
    }
    while (events.length < 7864) events.push({ kind: 'ptc-start', seq: seq++, callId: 'nested-' + seq, rootCallId: 'root', parentCallId: 'root' });
    const started = performance.now();
    const compacted = compactQuestionEvents(events);
    const elapsed = performance.now() - started;
    expect(events).toHaveLength(7864);
    expect(compacted).toHaveLength(1000);
    expect(elapsed).toBeLessThan(50);
  });
});
