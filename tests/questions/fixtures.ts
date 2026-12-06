import type {} from '@deepseek-ai/dsh-tools';
import type { SessionEvent, SessionEventType } from '@deepseek-ai/dsh-session';
import type { QuestionAnswer, QuestionPage, QuestionRound, RoundPage } from '../../src/shared/types.js';
import type { QuestionEvent } from '../../src/questions/index.js';
import { questionIdForCall, questionRevisionRequestId } from '../../src/shared/question-revision.js';

function canonical<T extends SessionEventType>(seq: number, type: T, data: SessionEvent<T>['data']): QuestionEvent {
  // Brands are supplied by the native session log; fixtures preserve its published payload shapes.
  return { seq: seq as SessionEvent['seq'], type, data };
}
type CallId = SessionEvent<'tool/call'>['data']['callId'];
export const choice: QuestionPage = { question: 'Choose **storage**', type: 'exclusive', context: 'A *shared* choice.', weight: 'critical',
  options: [{ title: 'Local', description: 'Keep **files** locally.' }, { title: 'Remote', description: 'Use a remote service.' }], model_lean: 'Local', model_lean_reason: 'No extra service.' };
export const multi: QuestionPage = { question: 'Choose capabilities', type: 'non_exclusive', options: [{ title: 'Read', description: 'Read data.' }, { title: 'Write', description: 'Edit data.' }] };
export const free: QuestionPage = { question: 'Explain the constraints', type: 'freetext' };
export function call(seq: number, turn: number, callId: string, name = 'decision_request'): QuestionEvent {
  return canonical(seq, 'tool/call', { turn, step: 0, callId: callId as CallId, name, arguments: '{}' });
}
export function result(seq: number, turn: number, callId: string, page: QuestionPage = choice): QuestionEvent {
  return canonical(seq, 'tool/result', { turn, step: 0, message: { role: 'tool', id: ('result-' + callId) as SessionEvent<'tool/result'>['data']['message']['id'],
    source: { kind: 'tool', callId: callId as CallId }, toolCallId: callId as CallId, content: [] }, meta: { kind: 'kanban.question-page', version: 1, page: JSON.parse(JSON.stringify(page)) } });
}
export function end(seq: number, turn: number): QuestionEvent { return canonical(seq, 'turn/end', { turn, reason: { kind: 'completed' } }); }
/** A turn that was interrupted before completing: a replacement it staged is never published. */
export function abortedEnd(seq: number, turn: number): QuestionEvent { return canonical(seq, 'turn/end', { turn, reason: { kind: 'aborted', reason: { kind: 'user' } } }); }
/** The canonical opener of one turn. */
export function turnStart(seq: number, turn: number): QuestionEvent { return canonical(seq, 'turn/start', { turn }); }
export function human(seq: number): QuestionEvent { return canonical(seq, 'user/message', { role: 'user', id: ('human-' + seq) as SessionEvent<'user/message'>['data']['id'], source: { kind: 'user' }, content: [{ type: 'text', text: 'I prefer a normal text reply.' }] }); }
export function runtime(seq: number): QuestionEvent { return canonical(seq, 'user/message', { role: 'user', id: ('context-' + seq) as SessionEvent<'user/message'>['data']['id'], source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'Runtime context changed.' }] }); }
export function ptcStart(seq: number, rootCallId: string, subCallId: string, parentCallId = rootCallId): QuestionEvent {
  // Executor-owned extension events are intentionally read as structural data;
  // importing their producer would add the chat transport to this plugin's SDK.
  return { seq, type: 'tool/ptc-dispatch-start', data: { rootCallId: rootCallId as CallId, parentCallId: parentCallId as CallId, subCallId: subCallId as CallId, name: 'decision_request', arguments: {} } };
}
export function ptcResult(seq: number, rootCallId: string, subCallId: string, page: QuestionPage = choice, parentCallId = rootCallId): QuestionEvent {
  return { seq, type: 'tool/ptc-dispatch', data: { rootCallId: rootCallId as CallId, parentCallId: parentCallId as CallId, subCallId: subCallId as CallId,
    name: 'decision_request', arguments: {}, isError: false, content: [], meta: { kind: 'kanban.question-page', version: 1, page: JSON.parse(JSON.stringify(page)) } } };
}
/** One round page with the identity and content revision the projection derives for it. */
/** One admitted revision request, as the host records it: a human prompt naming its round and page. */
export function revisionRequest(seq: number, roundId: string, questionId: string, nonce = '0123456789abcdef'): QuestionEvent {
  return canonical(seq, 'user/message', {
    role: 'user',
    id: ('revision-' + seq) as SessionEvent<'user/message'>['data']['id'],
    source: { kind: 'user', rpcId: questionRevisionRequestId(roundId, questionId, nonce) } as never,
    content: [{ type: 'text', text: 'Revise question 1 (More context)' }],
  });
}
/** One replacement the agent returned for a requested page, in the response turn. */
export function revisionResult(seq: number, turn: number, callId: string, questionId: string, page: QuestionPage): QuestionEvent {
  return canonical(seq, 'tool/result', {
    turn,
    step: 0,
    message: { role: 'tool', id: ('result-' + callId) as SessionEvent<'tool/result'>['data']['message']['id'],
      source: { kind: 'tool', callId: callId as CallId }, toolCallId: callId as CallId, content: [] },
    meta: { kind: 'kanban.question-page', version: 1, page: JSON.parse(JSON.stringify(page)), replaces: questionId },
  });
}
/** One replacement the agent returned through a nested dispatch, in the response turn. */
export function revisionPtcResult(seq: number, rootCallId: string, subCallId: string, questionId: string, page: QuestionPage, parentCallId = rootCallId): QuestionEvent {
  return { seq, type: 'tool/ptc-dispatch', data: { rootCallId: rootCallId as CallId, parentCallId: parentCallId as CallId, subCallId: subCallId as CallId,
    name: 'decision_request', arguments: {}, isError: false, content: [], meta: { kind: 'kanban.question-page', version: 1, page: JSON.parse(JSON.stringify(page)), replaces: questionId } } };
}
export function roundPage(callId: string, page: QuestionPage, sequence = 0, contentRevision = 0): RoundPage {
  return { callId, sequence, page, questionId: questionIdForCall(callId), contentRevision };
}
export function round(pages: QuestionPage[] = [choice], complete = true): QuestionRound {
  return { id: 'round-1', sessionId: 'session-1', turnId: '1', pages: pages.map((page, index) => roundPage('page-' + index, page, index)), complete, answered: false };
}
export function answer(overrides: Partial<QuestionAnswer> = {}): QuestionAnswer { return { choices: [], text: '', other: '', notes: '', revision: 0, ...overrides }; }
