import type { QuestionPage, QuestionRevisionPage, QuestionRevisionState, QuestionRound, RoundPage } from '../shared/types.js';
import { KanbanError } from '../shared/errors.js';
import { questionCallIdOf, questionIdForCall, questionRevisionRequestOf } from '../shared/question-revision.js';
import { answeredRoundIds, type HumanReply } from './answer-reply.js';
import { validateQuestionPage } from './validation.js';

/** Structural input accepted by the published SDK's canonical SessionEvent union. */
export interface QuestionEvent { readonly type: string; readonly seq: number; readonly data: unknown }

/** One page's placement: the round turn that owns it and the sequence that orders it. */
interface Placement { readonly turn: number; readonly sequence: number }

export type ProjectionEvent =
  | { kind: 'call'; seq: number; turn: number; callId: string; name: string }
  | { kind: 'ptc-start'; seq: number; callId: string; rootCallId: string; parentCallId: string }
  | { kind: 'native-page'; seq: number; turn: number; callId: string; page: QuestionPage }
  | { kind: 'ptc-page'; seq: number; callId: string; rootCallId: string; parentCallId: string; page: QuestionPage }
  | { kind: 'revision-page'; seq: number; turn: number; callId: string; questionId: string; page: QuestionPage }
  | { kind: 'revision-ptc-page'; seq: number; callId: string; rootCallId: string; parentCallId: string; questionId: string; page: QuestionPage }
  | { kind: 'revision-request'; seq: number; roundId: string; questionId: string; requestId: string }
  | { kind: 'turn-start'; seq: number; turn: number }
  | { kind: 'end'; seq: number; turn: number; completed: boolean }
  | { kind: 'human'; seq: number };

/** Minimal projection data only: no transcripts, tool arguments, or human message text. */
export interface QuestionIndexSnapshot {
  version: 1;
  sessions: Array<{ sessionId: string; events: ProjectionEvent[]; dismissedTurns?: number[] }>;
}

/** One conversation's durable projection record, independent of board or task state. */
export interface QuestionSessionRecord {
  version: 1;
  sessionId: string;
  events: ProjectionEvent[];
  dismissedTurns?: number[];
}

/** One open revision request as the model-facing tool validates it. */
export interface OpenQuestionRevision {
  readonly roundId: string;
  readonly questionId: string;
  /** Every page identity of the requested round, so a genuine dependency can be named. */
  readonly questionIds: readonly string[];
  /** The turn that consumes the request; absent while only a durable attempt knows it. */
  readonly responseTurn?: number;
}

const EMPTY_ROUNDS: readonly QuestionRound[] = Object.freeze([]);
function object(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function integer(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0; }
function turnList(value: unknown, label: string): number[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some(turn => !integer(turn))) throw new KanbanError('INVALID_QUESTION_INDEX', label + ' must be an array of nonnegative turn numbers.');
  const result = [...new Set(value)].sort((a, b) => a - b);
  if (result.length !== value.length) throw new KanbanError('INVALID_QUESTION_INDEX', label + ' must not contain duplicate turns.');
  return result;
}
function id(value: unknown): value is string { return typeof value === 'string' && value.length > 0; }
function pageOf(meta: unknown): { page: QuestionPage; replaces?: string } | undefined {
  if (!object(meta) || meta.kind !== 'kanban.question-page' || meta.version !== 1) return undefined;
  try {
    const page = validateQuestionPage(meta.page);
    // Only an identity this plugin generates can name the page a call replaces.
    if (meta.replaces === undefined) return { page };
    return questionCallIdOf(meta.replaces) === undefined ? undefined : { page, replaces: meta.replaces as string };
  } catch { return undefined; }
}

function normalize(event: QuestionEvent): ProjectionEvent | undefined {
  if (!event || !integer(event.seq) || !object(event.data)) return undefined;
  const d = event.data;
  switch (event.type) {
    case 'tool/call':
      if (integer(d.turn) && id(d.callId) && id(d.name)) return { kind: 'call', seq: event.seq, turn: d.turn, callId: d.callId, name: d.name };
      break;
    case 'tool/result': {
      const message = d.message;
      if (!integer(d.turn) || !object(message) || message.role !== 'tool' || message.isError === true || !id(message.toolCallId)) break;
      if (!object(message.source) || message.source.kind !== 'tool' || message.source.callId !== message.toolCallId) break;
      const found = pageOf(d.meta);
      if (!found) break;
      return found.replaces === undefined
        ? { kind: 'native-page', seq: event.seq, turn: d.turn, callId: message.toolCallId, page: found.page }
        : { kind: 'revision-page', seq: event.seq, turn: d.turn, callId: message.toolCallId, questionId: found.replaces, page: found.page };
    }
    case 'tool/ptc-dispatch-start':
      if (id(d.subCallId) && id(d.rootCallId) && id(d.parentCallId)) return { kind: 'ptc-start', seq: event.seq, callId: d.subCallId, rootCallId: d.rootCallId, parentCallId: d.parentCallId };
      break;
    case 'tool/ptc-dispatch': {
      if (d.isError !== false || !id(d.subCallId) || !id(d.rootCallId) || !id(d.parentCallId)) break;
      const found = pageOf(d.meta);
      if (!found) break;
      const base = { seq: event.seq, callId: d.subCallId, rootCallId: d.rootCallId, parentCallId: d.parentCallId };
      return found.replaces === undefined
        ? { kind: 'ptc-page', ...base, page: found.page }
        : { kind: 'revision-ptc-page', ...base, questionId: found.replaces, page: found.page };
    }
    case 'turn/start':
      if (integer(d.turn)) return { kind: 'turn-start', seq: event.seq, turn: d.turn };
      break;
    case 'turn/end':
      if (integer(d.turn)) {
        // Only a completed turn resolves a request. An aborted, interrupted, or failed
        // turn restores the round even when it staged a valid replacement.
        const reason = object(d.reason) ? d.reason.kind : undefined;
        return { kind: 'end', seq: event.seq, turn: d.turn, completed: reason === 'completed' };
      }
      break;
    case 'user/message':
      // Runtime context and goal continuations are user-role messages, not human answers.
      if (d.role === 'user' && object(d.source) && d.source.kind === 'user') {
        const revision = questionRevisionRequestOf(d.source.rpcId);
        if (revision !== undefined) return { kind: 'revision-request', seq: event.seq, roundId: revision.roundId, questionId: revision.questionId, requestId: revision.requestId };
        return { kind: 'human', seq: event.seq };
      }
      break;
  }
  return undefined;
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function copyEvent(value: unknown): ProjectionEvent {
  if (!object(value) || !integer(value.seq)) throw new KanbanError('INVALID_QUESTION_INDEX', 'Invalid question projection event.');
  const seq = value.seq;
  if (value.kind === 'human') return { kind: 'human', seq };
  if (value.kind === 'turn-start' && integer(value.turn)) return { kind: 'turn-start', seq, turn: value.turn };
  // Records stored before terminal outcomes were projected keep their previous resolution.
  if (value.kind === 'end' && integer(value.turn)) return { kind: 'end', seq, turn: value.turn, completed: value.completed !== false };
  if (value.kind === 'call' && integer(value.turn) && id(value.callId) && id(value.name)) return { kind: 'call', seq, turn: value.turn, callId: value.callId, name: value.name };
  if (value.kind === 'native-page' && integer(value.turn) && id(value.callId)) return { kind: 'native-page', seq, turn: value.turn, callId: value.callId, page: validateQuestionPage(value.page) };
  if (value.kind === 'revision-page' && integer(value.turn) && id(value.callId) && id(value.questionId)) {
    return { kind: 'revision-page', seq, turn: value.turn, callId: value.callId, questionId: value.questionId, page: validateQuestionPage(value.page) };
  }
  if (value.kind === 'revision-request' && id(value.roundId) && id(value.questionId) && id(value.requestId)) {
    return { kind: 'revision-request', seq, roundId: value.roundId, questionId: value.questionId, requestId: value.requestId };
  }
  if ((value.kind === 'ptc-start' || value.kind === 'ptc-page' || value.kind === 'revision-ptc-page') && id(value.callId) && id(value.rootCallId) && id(value.parentCallId)) {
    const base = { seq, callId: value.callId, rootCallId: value.rootCallId, parentCallId: value.parentCallId };
    if (value.kind === 'ptc-start') return { kind: 'ptc-start', ...base };
    if (value.kind === 'ptc-page') return { kind: 'ptc-page', ...base, page: validateQuestionPage(value.page) };
    if (!id(value.questionId)) throw new KanbanError('INVALID_QUESTION_INDEX', 'Unknown or malformed question projection event.');
    return { kind: 'revision-ptc-page', ...base, questionId: value.questionId, page: validateQuestionPage(value.page) };
  }
  throw new KanbanError('INVALID_QUESTION_INDEX', 'Unknown or malformed question projection event.');
}

/** The round turn a round identity names, or undefined when it names another conversation. */
function turnOfRoundId(sessionId: string, roundId: unknown): number | undefined {
  const prefix = 'question-round:' + sessionId + ':';
  if (typeof roundId !== 'string' || !roundId.startsWith(prefix)) return undefined;
  const turn = Number(roundId.slice(prefix.length));
  return Number.isSafeInteger(turn) && turn >= 0 ? turn : undefined;
}

function sameOptions(left: QuestionPage['options'], right: QuestionPage['options']): boolean {
  if (left === undefined || right === undefined) return left === right;
  if (left.length !== right.length) return false;
  // Only the available answers matter, not their presentation order: a stored choice is a
  // title, so reordering the same titles and descriptions keeps the answer valid.
  const described = new Map(left.map(option => [option.title, option.description]));
  return right.every(option => described.get(option.title) === option.description);
}

/**
 * Whether two page versions answer the same question with the same available answers.
 *
 * A changed wording, response type, or option set requires a new answer; an explanatory
 * context, weight, hint, or recommendation change keeps the answer the person already gave.
 */
export function sameQuestionContent(left: QuestionPage, right: QuestionPage): boolean {
  return left.question === right.question && left.type === right.type && sameOptions(left.options, right.options);
}

interface BuiltPage { callId: string; sequence: number; page: QuestionPage; contentRevision: number }
interface BuiltRound { pages: Map<string, BuiltPage>; latestResult: number }

type CallEvent = Extract<ProjectionEvent, { kind: 'call' }>;
type StartEvent = Extract<ProjectionEvent, { kind: 'ptc-start' }>;
type EndEvent = Extract<ProjectionEvent, { kind: 'end' }>;
type TurnStartEvent = Extract<ProjectionEvent, { kind: 'turn-start' }>;
type RevisionRequestEvent = Extract<ProjectionEvent, { kind: 'revision-request' }>;
type RevisionPageEvent = Extract<ProjectionEvent, { kind: 'revision-page' }>;

function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

/** The last entry of a seq-ordered list strictly before a position. */
function lastBefore<T extends { seq: number }>(list: readonly T[] | undefined, seq: number, accept: (value: T) => boolean = () => true): T | undefined {
  if (list === undefined) return undefined;
  // Binary-search the first entry at or after seq; the accepted answer precedes it.
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (list[middle]!.seq < seq) low = middle + 1;
    else high = middle;
  }
  for (let index = low - 1; index >= 0; index -= 1) {
    const value = list[index]!;
    if (accept(value)) return value;
  }
  return undefined;
}

/** Indexes shared by round building and call/serialization ownership reads; events must be seq-ordered. */
interface EventIndex {
  callsById: Map<string, CallEvent[]>;
  startsById: Map<string, StartEvent[]>;
  endsByTurn: Map<number, EndEvent[]>;
  turnStarts: TurnStartEvent[];
  requests: RevisionRequestEvent[];
  /** Seq-ordered turn-bearing events with the running maximum turn before each position. */
  turnEntries: Array<{ seq: number; turn: number }>;
  turnPrefixMax: number[];
  lastCallsByCallId: Map<string, CallEvent>;
}

function indexEvents(events: readonly ProjectionEvent[]): EventIndex {
  const callsById = new Map<string, CallEvent[]>();
  const startsById = new Map<string, StartEvent[]>();
  const endsByTurn = new Map<number, EndEvent[]>();
  const turnStarts: TurnStartEvent[] = [];
  const requests: RevisionRequestEvent[] = [];
  const turnEntries: Array<{ seq: number; turn: number }> = [];
  const turnPrefixMax: number[] = [];
  const lastCallsByCallId = new Map<string, CallEvent>();
  let runningTurn = 0;
  for (const event of events) {
    if (event.kind === 'call') {
      pushTo(callsById, event.callId, event);
      lastCallsByCallId.set(event.callId, event);
    } else if (event.kind === 'ptc-start') {
      pushTo(startsById, event.callId, event);
    } else if (event.kind === 'end') {
      pushTo(endsByTurn, event.turn, event);
    } else if (event.kind === 'turn-start') {
      turnStarts.push(event);
    } else if (event.kind === 'revision-request') {
      requests.push(event);
    }
    if ('turn' in event && integer(event.turn)) {
      turnEntries.push({ seq: event.seq, turn: event.turn });
      runningTurn = Math.max(runningTurn, event.turn);
      turnPrefixMax.push(runningTurn);
    }
  }
  return { callsById, startsById, endsByTurn, turnStarts, requests, turnEntries, turnPrefixMax, lastCallsByCallId };
}

function buildRounds(sessionId: string, entries: Iterable<ProjectionEvent>, dismissedTurns: ReadonlySet<number> = new Set()): readonly QuestionRound[] {
  const events = [...entries].sort((a, b) => a.seq - b.seq);
  const index = indexEvents(events);
  const { callsById, startsById, endsByTurn, turnStarts, requests, turnEntries, turnPrefixMax } = index;
  /** The placement of a PTC settlement: its actual native root call proves ownership. */
  const ptcPlacement = (event: Extract<ProjectionEvent, { kind: 'ptc-page' | 'revision-ptc-page' }>): Placement | undefined => {
    const root = lastBefore(callsById.get(event.rootCallId), event.seq);
    if (!root) return undefined;
    const rootEnds = endsByTurn.get(root.turn);
    if (rootEnds !== undefined && rootEnds.some(end => end.seq > root.seq && end.seq < event.seq)) return undefined;
    const start = lastBefore(startsById.get(event.callId), event.seq);
    if (start && (start.rootCallId !== event.rootCallId || start.parentCallId !== event.parentCallId)) return undefined;
    return { turn: root.turn, sequence: start?.seq ?? event.seq };
  };
  /** The turn that owns one page event, using the same ownership rules as the projection always has. */
  const placementOf = (event: ProjectionEvent): Placement | undefined => {
    if (event.kind === 'native-page' || event.kind === 'revision-page') {
      const call = lastBefore(callsById.get(event.callId), event.seq, candidate => candidate.turn === event.turn);
      return { turn: event.turn, sequence: call?.seq ?? event.seq };
    }
    if (event.kind === 'ptc-page' || event.kind === 'revision-ptc-page') return ptcPlacement(event);
    return undefined;
  };
  const rounds = new Map<number, BuiltRound>();
  const creations: Array<{ turn: number; sequence: number; callId: string; page: QuestionPage; resultSeq: number }> = [];
  const replacementsByTurn = new Map<number, Array<{ seq: number; questionId: string; page: QuestionPage }>>();
  for (const event of events) {
    if (event.kind !== 'native-page' && event.kind !== 'ptc-page' && event.kind !== 'revision-page' && event.kind !== 'revision-ptc-page') continue;
    const placement = placementOf(event);
    if (placement === undefined) continue;
    if (event.kind === 'revision-page' || event.kind === 'revision-ptc-page') {
      pushTo(replacementsByTurn, placement.turn, { seq: event.seq, questionId: event.questionId, page: event.page });
      continue;
    }
    creations.push({ turn: placement.turn, sequence: placement.sequence, callId: event.callId, page: event.page, resultSeq: event.seq });
  }
  for (const creation of creations) {
    const round = rounds.get(creation.turn) ?? { pages: new Map<string, BuiltPage>(), latestResult: -1 };
    if (round.pages.has(creation.callId)) continue;
    round.pages.set(creation.callId, { callId: creation.callId, sequence: creation.sequence, page: creation.page, contentRevision: 0 });
    // A round is complete only after its last creation result, whichever page arrives last.
    round.latestResult = Math.max(round.latestResult, creation.resultSeq);
    rounds.set(creation.turn, round);
  }
  const revisions = new Map<number, QuestionRevisionState>();
  const lastTurnBefore = (seq: number): number => {
    let low = 0;
    let high = turnEntries.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (turnEntries[middle]!.seq < seq) low = middle + 1;
      else high = middle;
    }
    return low === 0 ? 0 : turnPrefixMax[low - 1]!;
  };
  for (const request of requests) {
    const turn = turnOfRoundId(sessionId, request.roundId);
    if (turn === undefined) continue;
    const round = rounds.get(turn);
    if (round === undefined || dismissedTurns.has(turn)) continue;
    const pageOfId = (questionId: string): BuiltPage | undefined => {
      const callId = questionCallIdOf(questionId);
      return callId === undefined ? undefined : round.pages.get(callId);
    };
    if (pageOfId(request.questionId) === undefined) continue;
    // The request message is recorded inside the turn that consumes it, so the canonical
    // turn start immediately before it is the owning turn. A record written before turn
    // starts were projected falls back to the next turn number.
    const enclosing = lastBefore(turnStarts, request.seq);
    const responseTurn = enclosing?.turn ?? lastTurnBefore(request.seq) + 1;
    const responseEnds = endsByTurn.get(responseTurn);
    const end = responseEnds?.at(-1);
    if (end === undefined || end.seq <= request.seq) {
      revisions.set(turn, { status: 'pending', requestId: request.requestId, questionId: request.questionId, responseTurn, changed: [] });
      continue;
    }
    // An aborted, interrupted, or failed turn publishes nothing, even when it staged a
    // valid replacement; the original pages and drafts stay as they were.
    const accepted: Array<{ seq: number; questionId: string; page: QuestionPage }> = [];
    if (end.completed) {
      const responseReplacements = replacementsByTurn.get(responseTurn) ?? [];
      // The list is seq-ordered; start at the first replacement after the request.
      let low = 0;
      let high = responseReplacements.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (responseReplacements[middle]!.seq <= request.seq) low = middle + 1;
        else high = middle;
      }
      for (let position = low; position < responseReplacements.length; position += 1) {
        const replacement = responseReplacements[position]!;
        if (replacement.seq >= end.seq) break;
        if (pageOfId(replacement.questionId) !== undefined) accepted.push(replacement);
      }
    }
    // A turn that returns only dependencies is not a valid revision of the requested page.
    if (!accepted.some(replacement => replacement.questionId === request.questionId)) {
      revisions.set(turn, { status: 'failed', requestId: request.requestId, questionId: request.questionId, responseTurn, changed: [] });
      continue;
    }
    // Only the final eligible replacement per page is published. Intermediate staged writes
    // are never visible, so a page that ends with the same wording it had before keeps its
    // answer even when an earlier staged write changed it.
    const finalPage = new Map<string, QuestionPage>();
    for (const replacement of accepted) finalPage.set(replacement.questionId, replacement.page);
    const changed = new Map<string, boolean>();
    for (const [questionId, final] of finalPage) {
      const page = pageOfId(questionId);
      if (page === undefined) continue;
      const requiresNewAnswer = !sameQuestionContent(page.page, final);
      page.page = final;
      if (requiresNewAnswer) page.contentRevision += 1;
      changed.set(questionId, requiresNewAnswer);
    }
    revisions.set(turn, { status: 'updated', requestId: request.requestId, questionId: request.questionId, responseTurn, changed: changedPages(round, changed) });
  }
  return freeze([...rounds].map(([turn, round]): QuestionRound => {
    const finalEnd = endsByTurn.get(turn)?.at(-1);
    return {
      id: 'question-round:' + sessionId + ':' + turn,
      sessionId,
      turnId: String(turn),
      pages: [...round.pages.values()].sort((a, b) => a.sequence - b.sequence || a.callId.localeCompare(b.callId)).map((page): RoundPage => ({
        callId: page.callId,
        sequence: page.sequence,
        page: page.page,
        questionId: questionIdForCall(page.callId),
        contentRevision: page.contentRevision,
      })),
      complete: finalEnd !== undefined && finalEnd.seq > round.latestResult,
      // A round is retired only by its own submission or by dismissal, both recorded in
      // the durable no-longer-answerable list. An ordinary chat message never retires it:
      // it cannot tell an answer from a steering remark, and on a stack it would retire
      // every other open round too. The retired round stays in the projection so the
      // client can drop its draft in the same frame; its stored pages are pruned, so a
      // reload no longer presents it.
      answered: dismissedTurns.has(turn),
      ...(revisions.has(turn) ? { revision: revisions.get(turn)! } : {}),
    };
  }).sort((a, b) => Number(a.turnId) - Number(b.turnId)));
}

/** The changed pages in the round's own page order. */
function changedPages(round: BuiltRound, changed: ReadonlyMap<string, boolean>): QuestionRevisionPage[] {
  return [...round.pages.values()]
    .sort((left, right) => left.sequence - right.sequence || left.callId.localeCompare(right.callId))
    .flatMap(page => {
      const questionId = questionIdForCall(page.callId);
      const requiresNewAnswer = changed.get(questionId);
      return requiresNewAnswer === undefined ? [] : [{ questionId, requiresNewAnswer }];
    });
}

/**
 * Keep only the events a round derives from. Revision evidence is kept whole: a record
 * with a revision request keeps every event, because the legacy lastTurnBefore fallback
 * derives the response turn from the first event of each turn and no revision may lose a
 * call event. Otherwise every non-call event is kept; a call or nested-call start named
 * by a kept page is kept; and a call of a turn with no later end is kept. Calls of ended
 * turns that no page names are dropped. Events must be seq-ordered and already free of
 * dismissed-turn pages.
 */
export function compactQuestionEvents(events: readonly ProjectionEvent[]): ProjectionEvent[] {
  if (events.some(event => event.kind === 'revision-request')) return [...events];
  const named = new Set<string>();
  const lastEnd = new Map<number, number>();
  for (const event of events) {
    if (event.kind === 'native-page' || event.kind === 'revision-page') {
      named.add(event.callId);
    } else if (event.kind === 'ptc-page' || event.kind === 'revision-ptc-page') {
      named.add(event.rootCallId);
      named.add(event.callId);
    } else if (event.kind === 'end') {
      const current = lastEnd.get(event.turn);
      if (current === undefined || event.seq > current) lastEnd.set(event.turn, event.seq);
    }
  }
  return events.filter(event => {
    if (event.kind !== 'call' && event.kind !== 'ptc-start') return true;
    if (named.has(event.callId)) return true;
    if (event.kind !== 'call') return false;
    const end = lastEnd.get(event.turn);
    return end === undefined || end <= event.seq;
  });
}

/** Canonical-event projection independent of native registration, storage, and presentation. */
export class QuestionIndex {
  private events = new Map<string, Map<number, ProjectionEvent>>();
  private maxSeq = new Map<string, number>();
  private dismissed = new Map<string, Set<number>>();
  private rounds = new Map<string, readonly QuestionRound[]>();
  private revisions = new Map<string, number>();
  private allRounds: readonly QuestionRound[] = EMPTY_ROUNDS;
  private listeners = new Set<() => void>();
  private disposed = false;

  constructor(snapshot?: unknown) { if (snapshot !== undefined) this.load(snapshot); }

  /** Returns whether new relevant canonical information was admitted. Replay duplicates are no-ops. */
  apply(sessionId: string, event: QuestionEvent): boolean {
    if (this.disposed || !id(sessionId)) return false;
    const entry = normalize(event);
    if (!entry) return false;
    const session = this.events.get(sessionId) ?? new Map<number, ProjectionEvent>();
    if (session.has(entry.seq)) return false;
    const previousMax = this.maxSeq.get(sessionId) ?? -1;
    // A call, nested start, human message, or turn start above every admitted event
    // cannot change an existing round, so the projection stays untouched while the
    // event is still admitted (and therefore persisted by the host).
    const inert = (entry.kind === 'call' || entry.kind === 'ptc-start' || entry.kind === 'human' || entry.kind === 'turn-start')
      && entry.seq > previousMax;
    session.set(entry.seq, entry);
    if (entry.seq > previousMax) this.maxSeq.set(sessionId, entry.seq);
    this.events.set(sessionId, session);
    if (inert) return true;
    this.rebuild(sessionId);
    this.emit();
    return true;
  }

  /**
   * Admit a batch (for example a replayed log) with one rebuild and one notification.
   * Returns the number of newly admitted projection events.
   */
  applyAll(sessionId: string, events: Iterable<QuestionEvent>): number {
    if (this.disposed || !id(sessionId)) return 0;
    const session = this.events.get(sessionId) ?? new Map<number, ProjectionEvent>();
    let admitted = 0;
    let highest = this.maxSeq.get(sessionId) ?? -1;
    for (const event of events) {
      const entry = normalize(event);
      if (!entry || session.has(entry.seq)) continue;
      session.set(entry.seq, entry);
      if (entry.seq > highest) highest = entry.seq;
      admitted += 1;
    }
    if (admitted === 0) return 0;
    this.events.set(sessionId, session);
    if (highest >= 0) this.maxSeq.set(sessionId, highest);
    this.rebuild(sessionId);
    this.emit();
    return admitted;
  }

  /** Stable snapshots between changes, suitable for useSyncExternalStore consumers. */
  getRounds(sessionId?: string): readonly QuestionRound[] {
    return sessionId === undefined ? this.allRounds : this.rounds.get(sessionId) ?? EMPTY_ROUNDS;
  }

  /** Monotonic per-conversation projection revision; unrelated sessions never advance it. */
  revisionOf(sessionId: string): number { return this.revisions.get(sessionId) ?? 0; }

  /** Includes incomplete rounds while questions are still arriving; no native tool is blocked. */
  pending(sessionId?: string): boolean { return this.getRounds(sessionId).some(round => !round.answered && round.pages.length > 0); }

  /**
   * The revision requests a replacement may answer right now.
   *
   * A request stays eligible only while its round is open and its response turn has not
   * ended, so a late call, a call for another round, or a call for a page the request did
   * not name cannot replace anything.
   */
  openRevisions(sessionId: string): readonly OpenQuestionRevision[] {
    return this.getRounds(sessionId)
      .filter(round => !round.answered && round.revision?.status === 'pending')
      .map(round => ({
        roundId: round.id,
        questionId: round.revision!.questionId,
        questionIds: round.pages.map(page => page.questionId),
        ...(round.revision!.responseTurn === undefined ? {} : { responseTurn: round.revision!.responseTurn }),
      }));
  }

  /**
   * The turn that owns one tool call, read from canonical ownership.
   *
   * A native call records its own turn; a nested dispatch is owned by its root call's turn.
   * The tool uses this to prove it is executing inside the response to a revision request,
   * so a call from an unrelated or already-running turn cannot stage a replacement.
   */
  turnOfCall(sessionId: string, callId: string): number | undefined {
    const events = [...(this.events.get(sessionId)?.values() ?? [])].sort((a, b) => a.seq - b.seq);
    const index = indexEvents(events);
    const direct = index.callsById.get(callId)?.at(-1);
    if (direct !== undefined) return direct.turn;
    const start = index.startsById.get(callId)?.at(-1);
    if (start === undefined) return undefined;
    return lastBefore(index.callsById.get(start.rootCallId), start.seq)?.turn;
  }

  /** Restore previously dismissed turns when a durable write could not be completed. */
  undismiss(sessionId: string, turns: readonly number[]): void {
    const dismissed = this.dismissed.get(sessionId);
    if (!dismissed) return;
    let changed = false;
    for (const turn of turns) if (dismissed.delete(turn)) changed = true;
    if (!changed) return;
    if (dismissed.size === 0) this.dismissed.delete(sessionId);
    this.rebuild(sessionId);
    // A rollback is a real state change: a live feed must see the round return.
    this.emit();
  }

  /**
   * Retire complete rounds whose own submission reply is already in the conversation.
   *
   * This reconstructs the durable retirement for a round answered before the plugin
   * recorded one. An ordinary chat message never matches the answer block, so it never
   * retires a round. Returns the number of turns newly retired.
   */
  retireAnsweredRounds(sessionId: string, replies: readonly HumanReply[]): number {
    if (this.disposed || !id(sessionId) || replies.length === 0) return 0;
    const rounds = this.rounds.get(sessionId) ?? [];
    const ids = answeredRoundIds(rounds, replies);
    return ids.length === 0 ? 0 : this.dismiss(sessionId, ids);
  }

  /** Drop every in-memory trace of one conversation whose task was deleted. */
  forget(sessionId: string): void {
    if (this.disposed || !id(sessionId)) return;
    let changed = false;
    if (this.events.delete(sessionId)) changed = true;
    if (this.maxSeq.delete(sessionId)) changed = true;
    if (this.dismissed.delete(sessionId)) changed = true;
    if (this.rounds.delete(sessionId)) changed = true;
    if (this.revisions.delete(sessionId)) changed = true;
    if (!changed) return;
    this.allRounds = freeze([...this.rounds].sort(([a], [b]) => a.localeCompare(b)).flatMap(([, rounds]) => [...rounds]));
    this.emit();
  }

  /** Permanently hide every supplied round in one conversation. Returns how many turns were newly dismissed. */
  dismiss(sessionId: string, roundIds: readonly string[]): number {
    if (this.disposed || !id(sessionId) || !Array.isArray(roundIds)) return 0;
    const prefix = 'question-round:' + sessionId + ':';
    const dismissed = new Set(this.dismissed.get(sessionId) ?? []);
    let added = 0;
    for (const roundId of roundIds) {
      if (typeof roundId !== 'string' || !roundId.startsWith(prefix)) continue;
      const turn = Number(roundId.slice(prefix.length));
      if (!Number.isSafeInteger(turn) || turn < 0 || dismissed.has(turn)) continue;
      dismissed.add(turn);
      added += 1;
    }
    if (added === 0) return 0;
    this.dismissed.set(sessionId, dismissed);
    this.rebuild(sessionId);
    this.emit();
    return added;
  }

  subscribe(listener: () => void): () => void {
    if (this.disposed) return () => {};
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  serialize(): QuestionIndexSnapshot {
    const sessionIds = new Set([...this.events.keys(), ...this.dismissed.keys()]);
    return { version: 1, sessions: [...sessionIds].sort((a, b) => a.localeCompare(b)).map(sessionId => {
      const dismissedTurns = this.dismissed.get(sessionId);
      return {
        sessionId,
        events: this.serializeEvents(sessionId),
        ...(dismissedTurns && dismissedTurns.size > 0 ? { dismissedTurns: [...dismissedTurns].sort((a, b) => a - b) } : {}),
      };
    }) };
  }

  /**
   * One conversation's projection record, or undefined when it holds no events or dismissals.
   * `retiring` previews turns that are about to stop being answerable, so the host can make
   * that durable before the feed or the attention snapshot ever exposes it.
   */
  serializeSession(sessionId: string, retiring: readonly number[] = []): QuestionSessionRecord | undefined {
    const events = this.events.get(sessionId);
    const dismissedTurns = this.dismissed.get(sessionId);
    const extra = new Set(retiring.filter(turn => Number.isSafeInteger(turn) && turn >= 0));
    if ((!events || events.size === 0) && (!dismissedTurns || dismissedTurns.size === 0) && extra.size === 0) return undefined;
    const merged = new Set([...(dismissedTurns ?? []), ...extra]);
    const serialized = this.serializeEvents(sessionId, [...extra]);
    // Nothing left to store: the caller removes the durable record instead of saving an empty one.
    if (serialized.length === 0 && merged.size === 0) return undefined;
    return {
      version: 1,
      sessionId,
      events: serialized,
      ...(merged.size > 0 ? { dismissedTurns: [...merged].sort((a, b) => a - b) } : {}),
    };
  }

  /** Drop stored question-page payloads for dismissed turns while retaining call/end/human evidence. */
  /** Drop stored question-page payloads for dismissed turns, then compact the remaining evidence. */
  private serializeEvents(sessionId: string, retiring: readonly number[] = []): ProjectionEvent[] {
    const events = [...(this.events.get(sessionId)?.values() ?? [])].sort((a, b) => a.seq - b.seq);
    const dismissedTurns = new Set([...(this.dismissed.get(sessionId) ?? []), ...retiring]);
    let retaining = events;
    if (dismissedTurns.size > 0) {
      const index = indexEvents(events);
      const ownsDismissedTurn = (turn: number): boolean => dismissedTurns.has(turn);
      retaining = events.filter(event => {
        if (event.kind === 'native-page' || event.kind === 'revision-page') return !ownsDismissedTurn(event.turn);
        if (event.kind === 'ptc-page' || event.kind === 'revision-ptc-page') {
          const root = index.lastCallsByCallId.get(event.rootCallId);
          return root === undefined || !ownsDismissedTurn(root.turn);
        }
        if (event.kind === 'revision-request') {
          const turn = turnOfRoundId(sessionId, event.roundId);
          return turn === undefined || !ownsDismissedTurn(turn);
        }
        return true;
      });
    }
    return compactQuestionEvents(retaining).map(event => copyEvent(event));
  }

  /**
   * Merge one durable record, validating every event before touching state.
   * Existing sequences win so canonical replay stays authoritative.
   */
  restoreSession(record: unknown): boolean {
    if (this.disposed) return false;
    if (!object(record) || record.version !== 1 || !id(record.sessionId) || !Array.isArray(record.events)) throw new KanbanError('INVALID_QUESTION_INDEX', 'Invalid question session record.');
    const sessionId = record.sessionId;
    const incoming = new Map<number, ProjectionEvent>();
    for (const stored of record.events) {
      const event = copyEvent(stored);
      if (incoming.has(event.seq)) throw new KanbanError('INVALID_QUESTION_INDEX', 'Duplicate question event sequence.');
      incoming.set(event.seq, event);
    }
    const restoredDismissed = turnList(record.dismissedTurns, 'dismissedTurns');
    const current = this.events.get(sessionId);
    const merged = current ? new Map(current) : new Map<number, ProjectionEvent>();
    let changed = false;
    for (const [seq, event] of incoming) if (!merged.has(seq)) { merged.set(seq, event); changed = true; }
    const dismissed = new Set(this.dismissed.get(sessionId) ?? []);
    for (const turn of restoredDismissed) if (!dismissed.has(turn)) { dismissed.add(turn); changed = true; }
    if (!changed) return false;
    this.events.set(sessionId, merged);
    let highest = -1;
    for (const thisEvent of merged.values()) if (thisEvent.seq > highest) highest = thisEvent.seq;
    if (highest >= 0) this.maxSeq.set(sessionId, highest);
    if (dismissed.size > 0) this.dismissed.set(sessionId, dismissed);
    this.rebuild(sessionId);
    this.emit();
    return true;
  }

  /** Replace atomically with validated projection data; completeness is reconstructed from actual end records. */
  load(snapshot: unknown): void {
    if (this.disposed) return;
    if (!object(snapshot) || snapshot.version !== 1 || !Array.isArray(snapshot.sessions)) throw new KanbanError('INVALID_QUESTION_INDEX', 'Unsupported question index snapshot.');
    const next = new Map<string, Map<number, ProjectionEvent>>();
    const nextDismissed = new Map<string, Set<number>>();
    for (const value of snapshot.sessions) {
      if (!object(value) || !id(value.sessionId) || !Array.isArray(value.events) || next.has(value.sessionId)) throw new KanbanError('INVALID_QUESTION_INDEX', 'Invalid or duplicate question session.');
      const events = new Map<number, ProjectionEvent>();
      for (const stored of value.events) {
        const event = copyEvent(stored);
        if (events.has(event.seq)) throw new KanbanError('INVALID_QUESTION_INDEX', 'Duplicate question event sequence.');
        events.set(event.seq, event);
      }
      next.set(value.sessionId, events);
      const dismissed = turnList(value.dismissedTurns, 'dismissedTurns');
      if (dismissed.length > 0) nextDismissed.set(value.sessionId, new Set(dismissed));
    }
    this.events = next;
    this.maxSeq.clear();
    for (const [sessionId, events] of next) {
      let highest = -1;
      for (const event of events.values()) if (event.seq > highest) highest = event.seq;
      if (highest >= 0) this.maxSeq.set(sessionId, highest);
    }
    this.dismissed = nextDismissed;
    this.rounds.clear();
    this.revisions.clear();
    this.allRounds = EMPTY_ROUNDS;
    for (const sessionId of new Set([...next.keys(), ...nextDismissed.keys()])) this.rebuild(sessionId);
    this.emit();
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
    this.events.clear();
    this.maxSeq.clear();
    this.dismissed.clear();
    this.rounds.clear();
    this.revisions.clear();
    this.allRounds = EMPTY_ROUNDS;
  }

  private rebuild(sessionId: string): void {
    this.rounds.set(sessionId, buildRounds(sessionId, this.events.get(sessionId)?.values() ?? [], this.dismissed.get(sessionId)));
    this.revisions.set(sessionId, (this.revisions.get(sessionId) ?? 0) + 1);
    this.allRounds = freeze([...this.rounds].sort(([a], [b]) => a.localeCompare(b)).flatMap(([, rounds]) => [...rounds]));
  }
  private emit(): void { for (const listener of [...this.listeners]) listener(); }
}