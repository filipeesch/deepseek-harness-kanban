/**
 * Deterministic test logs: a reference log with the measured proportions of the
 * real 23,556-event conversation, and a generated question-bearing log for
 * equivalence properties. No owner data and no model are involved.
 */
import type { QuestionPage } from '../../src/shared/types.js';
import { questionIdForCall, questionRevisionRequestId } from '../../src/shared/question-revision.js';

export interface GeneratedEvent { type: string; seq: number; data: unknown }
export interface QuestionLog { events: GeneratedEvent[]; dismissedTurns: number[] }

export const REFERENCE_LOG_SIZE = 23_556;
export const REFERENCE_COUNTS = Object.freeze({
  turnStarts: 119,
  calls: 1_547,
  nestedStarts: 6_062,
  questionPages: 21,
  ends: 119,
  human: 17,
  filler: 15_671,
});

const PAGE: QuestionPage = {
  question: 'Which path?',
  type: 'exclusive',
  options: [{ title: 'Alpha', description: 'first' }, { title: 'Beta', description: 'slower' }],
};

function pageCopy(index: number): QuestionPage {
  return { ...PAGE, question: 'Which path ' + (index + 1) + '?', context: 'Context ' + (index + 1) };
}

function turnStart(seq: number, turn: number): GeneratedEvent {
  return { type: 'turn/start', seq, data: { turn } };
}

function turnEnd(seq: number, turn: number, completed: boolean): GeneratedEvent {
  return { type: 'turn/end', seq, data: { turn, reason: completed ? { kind: 'completed' } : { kind: 'aborted', reason: { kind: 'user' } } } };
}

function humanMessage(seq: number, index: number): GeneratedEvent {
  return { type: 'user/message', seq, data: { role: 'user', id: 'human-' + index, source: { kind: 'user' }, content: [{ type: 'text', text: 'Human message ' + index }] } };
}

function toolCall(seq: number, turn: number, callId: string): GeneratedEvent {
  return { type: 'tool/call', seq, data: { turn, step: 0, callId, name: 'decision_request', arguments: '{}' } };
}

function nestedStart(seq: number, rootCallId: string, subCallId: string, parentCallId = rootCallId): GeneratedEvent {
  return { type: 'tool/ptc-dispatch-start', seq, data: { rootCallId, parentCallId, subCallId, name: 'decision_request', arguments: {} } };
}

function nativePage(seq: number, turn: number, callId: string, page: QuestionPage, replaces?: string): GeneratedEvent {
  return {
    type: 'tool/result', seq,
    data: {
      turn, step: 0,
      message: { role: 'tool', id: 'result-' + callId, source: { kind: 'tool', callId }, toolCallId: callId, content: [] },
      meta: { kind: 'kanban.question-page', version: 1, page, ...(replaces === undefined ? {} : { replaces }) },
    },
  };
}

function nestedPage(seq: number, rootCallId: string, subCallId: string, page: QuestionPage, parentCallId = rootCallId, replaces?: string): GeneratedEvent {
  return {
    type: 'tool/ptc-dispatch', seq,
    data: {
      rootCallId, parentCallId, subCallId, name: 'decision_request', arguments: {}, isError: false, content: [],
      meta: { kind: 'kanban.question-page', version: 1, page, ...(replaces === undefined ? {} : { replaces }) },
    },
  };
}

function filler(seq: number): GeneratedEvent {
  return { type: 'step/end', seq, data: { turn: 1, step: 0 } };
}

/**
 * Build the 23,556-event reference log. The admitted projection events are exactly
 * the measured proportions; the remaining events are non-question step records.
 */
export function referenceLog(sessionId = 'session-reference'): GeneratedEvent[] {
  const content: Array<Omit<GeneratedEvent, 'seq'>> = [];
  const push = (event: Omit<GeneratedEvent, 'seq'>): void => { content.push(event); };
  const turns = REFERENCE_COUNTS.turnStarts;
  const callsPerTurn = REFERENCE_COUNTS.calls / turns;
  const baseNested = Math.floor(REFERENCE_COUNTS.nestedStarts / REFERENCE_COUNTS.calls);
  const extraNested = REFERENCE_COUNTS.nestedStarts - baseNested * REFERENCE_COUNTS.calls;
  let callIndex = 0;
  let pageIndex = 0;
  let humanIndex = 0;
  // Seven native pages in turn 1, seven nested pages in turn 2, seven native pages in turn 3.
  for (let turn = 1; turn <= turns; turn += 1) {
    push({ type: 'turn/start', data: { turn } });
    if (turn <= REFERENCE_COUNTS.human) {
      humanIndex += 1;
      push({ type: 'user/message', data: humanMessage(0, humanIndex).data });
    }
    for (let slot = 0; slot < callsPerTurn; slot += 1) {
      const callId = `turn${turn}-call${slot}`;
      push({ type: 'tool/call', data: toolCall(0, turn, callId).data });
      const nested = baseNested + (callIndex < extraNested ? 1 : 0);
      for (let nestedIndex = 0; nestedIndex < nested; nestedIndex += 1) {
        const subCallId = callId + ':ptc:' + nestedIndex;
        push({ type: 'tool/ptc-dispatch-start', data: nestedStart(0, callId, subCallId).data });
        if (turn === 2 && slot < 7 && nestedIndex === 0) {
          push({ type: 'tool/ptc-dispatch', data: nestedPage(0, callId, subCallId, pageCopy(pageIndex)).data });
          pageIndex += 1;
        }
      }
      if ((turn === 1 || turn === 3) && slot < 7) {
        push({ type: 'tool/result', data: nativePage(0, turn, callId, pageCopy(pageIndex)).data });
        pageIndex += 1;
      }
      callIndex += 1;
    }
    push({ type: 'turn/end', data: turnEnd(0, turn, turn % 17 !== 0).data });
  }
  if (pageIndex !== REFERENCE_COUNTS.questionPages) throw new Error('Reference log pages mismatch: ' + pageIndex);
  // Interleave fillers through all gaps so every block is spread, then assign seq.
  const fillers = REFERENCE_LOG_SIZE - content.length;
  if (fillers !== REFERENCE_COUNTS.filler) throw new Error('Reference log filler mismatch: ' + fillers);
  const gaps = content.length + 1;
  const events: GeneratedEvent[] = [];
  let seq = 1;
  const emitFillers = (gap: number): void => {
    const count = Math.floor((gap + 1) * fillers / gaps) - Math.floor(gap * fillers / gaps);
    for (let index = 0; index < count; index += 1) events.push(filler(seq++));
  };
  for (let gap = 0; gap < gaps; gap += 1) {
    emitFillers(gap);
    if (gap < content.length) {
      events.push({ ...content[gap]!, seq: seq++ });
    }
  }
  if (events.length !== REFERENCE_LOG_SIZE) throw new Error('Reference log size mismatch: ' + events.length);
  return events;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export interface GeneratorOptions {
  seed?: number;
  sessionId?: string;
  turns?: number;
  callsPerTurn?: number;
  nestedPerCall?: number;
  /** Emit one question page every this many calls; 0 emits none. */
  pageEvery?: number;
  /** Request revisions of earlier pages on these turns. */
  revisionTurns?: readonly number[];
  /** Turns whose end is aborted or interrupted instead of completed. */
  abortedTurns?: readonly number[];
  /** Apply events in a deterministic shuffled arrival order. */
  shuffle?: boolean;
  /** Dismiss the first round after generation. */
  dismissFirstRound?: boolean;
}

/** Generate a small question-bearing log with turns, nested calls, pages, revisions, and aborted turns. */
export function generateQuestionLog(options: GeneratorOptions = {}): QuestionLog {
  const seed = options.seed ?? 1;
  const sessionId = options.sessionId ?? 'session-1';
  const turns = options.turns ?? 12;
  const callsPerTurn = options.callsPerTurn ?? 3;
  const nestedPerCall = options.nestedPerCall ?? 2;
  const pageEvery = options.pageEvery ?? 3;
  const revisionTurns = new Set(options.revisionTurns ?? [4, 8]);
  const abortedTurns = new Set(options.abortedTurns ?? [6]);
  const random = mulberry32(seed);
  const events: GeneratedEvent[] = [];
  let seq = 1;
  const push = (type: string, data: unknown): void => { events.push({ type, seq: seq++, data }); };
  const knownPages: Array<{ turn: number; callId: string; questionId: string }> = [];
  let pageIndex = 0;
  let humanIndex = 0;
  for (let turn = 1; turn <= turns; turn += 1) {
    push('turn/start', turnStart(0, turn).data);
    if (turn === 1 || random() < 0.25) {
      humanIndex += 1;
      push('user/message', humanMessage(0, humanIndex).data);
    }
    if (revisionTurns.has(turn) && knownPages.length > 0) {
      const target = knownPages[Math.floor(random() * knownPages.length)]!;
      const roundId = 'question-round:' + sessionId + ':' + target.turn;
      const nonce = '0123456789abcdef';
      push('user/message', {
        role: 'user',
        id: 'revision-' + seq,
        source: { kind: 'user', rpcId: questionRevisionRequestId(roundId, target.questionId, nonce) },
        content: [{ type: 'text', text: 'Please revise the question.' }],
      });
      const replacementCall = 'turn' + turn + '-revision';
      push('tool/call', toolCall(0, turn, replacementCall).data);
      push('tool/result', nativePage(0, turn, replacementCall, pageCopy(pageIndex++), target.questionId).data);
    }
    for (let slot = 0; slot < callsPerTurn; slot += 1) {
      const callId = 'turn' + turn + '-call' + slot;
      push('tool/call', toolCall(0, turn, callId).data);
      const nested = Math.max(0, nestedPerCall);
      for (let nestedIndex = 0; nestedIndex < nested; nestedIndex += 1) {
        const subCallId = callId + ':ptc:' + nestedIndex;
        push('tool/ptc-dispatch-start', nestedStart(0, callId, subCallId).data);
        if (pageEvery > 0 && (turn * callsPerTurn + slot + nestedIndex) % pageEvery === 0) {
          push('tool/ptc-dispatch', nestedPage(0, callId, subCallId, pageCopy(pageIndex++)).data);
          knownPages.push({ turn, callId: subCallId, questionId: questionIdForCall(subCallId) });
        }
      }
      if (pageEvery > 0 && (turn * callsPerTurn + slot) % pageEvery === 1) {
        push('tool/result', nativePage(0, turn, callId, pageCopy(pageIndex++)).data);
        knownPages.push({ turn, callId, questionId: questionIdForCall(callId) });
      }
    }
    push('turn/end', turnEnd(0, turn, !abortedTurns.has(turn)).data);
    if (random() < 0.3) {
      // A filler event that never normalizes into a projection event.
      push('step/end', { turn, step: 0 });
    }
  }
  const dismissedTurns = options.dismissFirstRound === true && knownPages.length > 0 ? [knownPages[0]!.turn] : [];
  if (options.shuffle === true) {
    // Deterministic permutations: interleave older and newer positions without changing seq.
    const shuffled: GeneratedEvent[] = [];
    const left = events.slice(0, Math.floor(events.length / 2));
    const right = events.slice(Math.floor(events.length / 2));
    for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
      if (index < right.length) shuffled.push(right[index]!);
      if (index < left.length) shuffled.push(left[index]!);
    }
    return { events: shuffled, dismissedTurns };
  }
  return { events, dismissedTurns };
}
