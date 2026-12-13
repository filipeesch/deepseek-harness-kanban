import { describe, expect, it } from 'vitest';
import {
  checkTranscriptCursor,
  clipTranscriptPage,
  decodeTranscriptCursor,
  encodeTranscriptCursor,
  projectTranscript,
  selectTranscriptPage,
  type TranscriptSender,
} from '../../src/domain/transcript.js';
import { questionIdForCall, questionRevisionRequestId } from '../../src/shared/question-revision.js';

const SESSION = 'session-1';

function user(seq: number, id: string, source: Record<string, unknown>, text: string) {
  return { type: 'user/message', seq, data: { id, role: 'user', source, content: [{ type: 'text', text }] } };
}

function assistant(seq: number, id: string, content: unknown[]) {
  return { type: 'assistant/message', seq, data: { turn: 1, step: 1, message: { id, role: 'assistant', source: { kind: 'model', provider: 'p', model: 'm' }, content } } };
}

/** One conversation with visible content interleaved with everything a read must exclude. */
function events() {
  return [
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    user(2, 'human-1', { kind: 'user' }, 'Please inspect the failure.'),
    user(3, 'context-1', { kind: 'runtime-context' }, 'Current runtime context.'),
    assistant(4, 'assistant-1', [
      { type: 'reasoning', text: 'private reasoning' },
      { type: 'text', text: 'The visible answer.' },
      { type: 'tool-call', id: 'call-1', name: 'decision_request', arguments: '{"secret":true}' },
    ]),
    { type: 'tool/call', seq: 5, data: { turn: 1, step: 1, callId: 'call-1', name: 'decision_request' } },
    {
      type: 'tool/result', seq: 6,
      data: {
        turn: 1, step: 1,
        message: { role: 'tool', toolCallId: 'call-1', isError: false, source: { kind: 'tool', callId: 'call-1' }, content: [] },
        meta: { kind: 'kanban.question-page', version: 1, page: { question: 'Which path?', type: 'exclusive', context: 'Context', options: [{ title: 'Alpha', description: 'first' }, { title: 'Beta', description: 'slower' }] } },
      },
    },
    { type: 'turn/end', seq: 7, data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'turn/start', seq: 8, data: { turn: 2 } },
    user(9, 'answer-1', { kind: 'user', rpcId: 'kanban.question-answer.v1:x:0123456789abcdef' }, '### 1. Which path?\nAnswer: Alpha'),
    user(10, 'received-1', { kind: 'task-message', requestId: 'task-message:s:1', senderTaskId: 'other-task', senderSessionId: 'other-session' }, 'Message from another card.'),
    assistant(11, 'nonvisible-1', [{ type: 'reasoning', text: 'only reasoning' }, { type: 'tool-call', id: 'call-2', name: 'bash', arguments: '{}' }]),
    user(12, 'notice-1', { kind: 'stage-notice' }, 'Stage notice: changed.'),
    { type: 'tool/result', seq: 13, data: { turn: 2, step: 1, message: { role: 'tool', toolCallId: 'call-2', isError: false, source: { kind: 'tool', callId: 'call-2' }, content: [{ type: 'text', text: 'tool output' }] } } },
  ];
}

function received(source: Record<string, unknown>): TranscriptSender | undefined {
  if (source.kind !== 'task-message') return undefined;
  return { kind: 'card', taskId: String(source.senderTaskId), sessionId: String(source.senderSessionId) };
}

describe('visible transcript projection', () => {
  it('keeps only visible human, assistant, question, answer, and received content in order', () => {
    const records = projectTranscript(SESSION, events(), received);
    expect(records.map(record => ({ seq: record.seq, kind: record.kind, text: record.text }))).toEqual([
      { seq: 2, kind: 'text', text: 'Please inspect the failure.' },
      { seq: 4, kind: 'text', text: 'The visible answer.' },
      { seq: 5, kind: 'question', text: 'Which path?' },
      { seq: 9, kind: 'answer', text: '### 1. Which path?\nAnswer: Alpha' },
      { seq: 10, kind: 'text', text: 'Message from another card.' },
    ]);
    expect(records[1]!.sender).toEqual({ kind: 'assistant' });
    // The question title is the record text; the display object carries only the fields beside it.
    expect(records[2]!.question).toEqual({ context: 'Context', type: 'exclusive', options: [{ title: 'Alpha', description: 'first' }, { title: 'Beta', description: 'slower' }] });
    expect(records[3]!.sender).toEqual({ kind: 'human' });
    expect(records[4]!.sender).toEqual({ kind: 'card', taskId: 'other-task', sessionId: 'other-session' });
  });

  it('attributes a standalone sender without inventing a card', () => {
    const records = projectTranscript(SESSION, [user(1, 'm', { kind: 'task-message', requestId: 'r', senderSessionId: 'standalone-session' }, 'hello')], source => ({ kind: 'standalone', sessionId: String(source.senderSessionId) }));
    expect(records).toHaveLength(1);
    expect(records[0]!.sender).toEqual({ kind: 'standalone', sessionId: 'standalone-session' });
  });
});

describe('backward paging over the visible transcript', () => {
  const records = projectTranscript(SESSION, events(), received);

  it('pages backward without gaps or duplicates while new messages arrive', () => {
    const tail = selectTranscriptPage(SESSION, records, { limit: 2 });
    expect(tail.records.map(record => record.seq)).toEqual([9, 10]);
    expect(tail.next).toBeDefined();
    // A newer message arrives after the first page; the older page must not include it.
    const appended = [...records, ...projectTranscript(SESSION, [user(20, 'new', { kind: 'user' }, 'newest')], received)];
    const older = selectTranscriptPage(SESSION, appended, { limit: 2, cursor: tail.next! });
    expect(older.records.map(record => record.seq)).toEqual([4, 5]);
    const oldest = selectTranscriptPage(SESSION, appended, { limit: 2, cursor: older.next! });
    expect(oldest.records.map(record => record.seq)).toEqual([2]);
    // A fresh tail read sees the append.
    expect(selectTranscriptPage(SESSION, appended, { limit: 1 }).records.map(record => record.seq)).toEqual([20]);
  });

  it('refuses a cursor whose anchor changed', () => {
    const tail = selectTranscriptPage(SESSION, records, { limit: 2 });
    const replaced = records.map(record => record.seq === 9 ? { ...record, key: 'different' } : record);
    expect(checkTranscriptCursor(replaced, tail.next!)).toBe('invalidated');
    expect(checkTranscriptCursor(records, tail.next!)).toBeUndefined();
  });

  it('round-trips a cursor and rejects a malformed one', () => {
    const cursor = selectTranscriptPage(SESSION, records, { limit: 2 }).next!;
    expect(decodeTranscriptCursor(encodeTranscriptCursor(cursor))).toEqual(cursor);
    expect(decodeTranscriptCursor('not-a-cursor')).toBeUndefined();
  });
});

describe('bounded response content', () => {
  it('clips a large record and reports the recoverable continuation instead of skipping it', () => {
    const huge = projectTranscript(SESSION, [user(1, 'm', { kind: 'user' }, 'x'.repeat(9000))], received);
    const clipped = clipTranscriptPage(huge, 1000);
    expect(clipped.records).toHaveLength(1);
    expect(clipped.records[0]!.text.length).toBeLessThan(9000);
    expect(clipped.continuations).toEqual([{ seq: 1, field: 'text', offset: 0, nextOffset: clipped.records[0]!.text.length, characters: 9000 }]);
    expect(clipped.dropped).toBe(0);
  });

  it('drops older records that cannot fit and reports how many left the page', () => {
    const many = projectTranscript(SESSION, [1, 2, 3, 4].map(seq => user(seq, 'm' + seq, { kind: 'user' }, 'y'.repeat(400))), received);
    const clipped = clipTranscriptPage(many, 900);
    expect(clipped.records.length).toBeGreaterThanOrEqual(1);
    expect(clipped.records.length).toBeLessThan(4);
    expect(clipped.records[clipped.records.length - 1]!.seq).toBe(4);
    expect(clipped.dropped).toBeGreaterThan(0);
  });

  it('recovers a clipped structured display field', () => {
    const context = 'c'.repeat(4000);
    const events = [
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'tool/call', seq: 2, data: { turn: 1, step: 1, callId: 'q', name: 'decision_request' } },
      { type: 'tool/result', seq: 3, data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'q', isError: false, source: { kind: 'tool', callId: 'q' }, content: [] }, meta: { kind: 'kanban.question-page', version: 1, page: { question: 'Q?', type: 'exclusive', context, options: [{ title: 'A', description: 'd'.repeat(3000) }, { title: 'B', description: 'short' }] } } } },
      { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
    ];
    const records = projectTranscript(SESSION, events, received);
    const clipped = clipTranscriptPage(records, 2000);
    const fields = clipped.continuations.map(value => value.field + ':' + (value.option ?? ''));
    expect(fields).toContain('context:');
    expect(fields).toContain('option:0');
    const contextFragment = clipped.continuations.find(value => value.field === 'context')!;
    expect(contextFragment.characters).toBe(4000);
    expect(clipped.records[0]!.question!.context!.length).toBe(contextFragment.nextOffset);
    expect(clipped.records[0]!.question!.options![0]!.description!.length).toBe(clipped.continuations.find(value => value.field === 'option')!.nextOffset);
  });
});

describe('frozen form revisions', () => {
  const page = (question: string, callId: string, turn: number) => ({
    type: 'tool/result',
    data: {
      turn, step: 1,
      message: { role: 'tool', toolCallId: callId, isError: false, source: { kind: 'tool', callId }, content: [] },
      meta: { kind: 'kanban.question-page', version: 1, page: { question, type: 'exclusive', options: [{ title: 'A', description: 'a' }, { title: 'B', description: 'b' }] } },
    },
  });
  const call = (seq: number, callId: string, turn: number) => ({ type: 'tool/call', seq, data: { turn, step: 1, callId, name: 'decision_request' } });

  function beforeRevision() {
    return [
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      user(2, 'human-1', { kind: 'user' }, 'first'),
      call(3, 'q1', 1),
      { ...page('Original question?', 'q1', 1), seq: 4 },
      { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
      { type: 'turn/start', seq: 6, data: { turn: 2 } },
      user(7, 'human-2', { kind: 'user' }, 'second'),
      { type: 'turn/end', seq: 8, data: { turn: 2, reason: { kind: 'completed' } } },
    ];
  }
  function revisionEvents() {
    const questionId = questionIdForCall('q1');
    const revised = page('Revised question?', 'q2', 3);
    return [
      { type: 'turn/start', seq: 9, data: { turn: 3 } },
      user(10, 'revision-request', { kind: 'user', rpcId: questionRevisionRequestId('question-round:' + SESSION + ':1', questionId, '0123456789abcdef') }, 'Please revise the question.'),
      call(11, 'q2', 3),
      { ...revised, seq: 12, data: { ...revised.data, meta: { ...revised.data.meta, replaces: questionId } } },
      { type: 'turn/end', seq: 13, data: { turn: 3, reason: { kind: 'completed' } } },
    ];
  }

  it('keeps an older page on the original revision while a new tail sees the revision', () => {
    const events = beforeRevision();
    const old = projectTranscript(SESSION, events, received);
    expect(old.find(value => value.kind === 'question')!.text).toBe('Original question?');
    const cursor = selectTranscriptPage(SESSION, old, { limit: 1 }).next!;
    expect(cursor.before).toBe(7);
    events.push(...revisionEvents());
    const frozen = projectTranscript(SESSION, events, received, { cut: cursor.tail });
    const continued = selectTranscriptPage(SESSION, frozen, { limit: 5, cursor });
    expect(continued.records.find(value => value.kind === 'question')!.text).toBe('Original question?');
    const fresh = projectTranscript(SESSION, events, received);
    expect(fresh.find(value => value.kind === 'question')!.text).toBe('Revised question?');
  });

  it('orders same-position records by key so a boundary cannot skip one', () => {
    const records = projectTranscript(SESSION, beforeRevision(), received);
    const question = records.find(value => value.kind === 'question')!;
    const cursor = { v: 1 as const, sessionId: SESSION, before: question.seq, beforeKey: question.key, tail: question.seq, tailKey: question.key, cut: question.seq };
    const page = selectTranscriptPage(SESSION, records, { limit: 5, cursor });
    expect(page.records.map(value => value.kind)).toEqual(['text']);
  });
});
