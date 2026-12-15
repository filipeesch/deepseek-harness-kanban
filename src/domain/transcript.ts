import type { QuestionRound } from '../shared/types.js';
import { QuestionIndex } from '../questions/indexer.js';
import { isAnswerReply } from '../questions/answer-reply.js';

/**
 * The passive, visible projection of one card conversation.
 *
 * It answers what a person would read in the transcript, never what the model was
 * sent: human input, displayed structured questions, submitted answers, visible
 * assistant text, and messages other agents addressed to the conversation. Tool
 * calls and results, private reasoning, system instructions, and automatic context
 * injections are excluded before anything is counted or paged.
 */

/** One durable Session event, read without the host's projection types. */
export interface TranscriptEvent {
  readonly type: string;
  readonly seq: number;
  readonly data: unknown;
}

/** Who produced one visible message, as far as the durable record proves. */
export type TranscriptSender =
  | { readonly kind: 'human' }
  | { readonly kind: 'assistant' }
  | { readonly kind: 'card'; readonly taskId: string; readonly sessionId?: string; readonly agent?: string }
  | { readonly kind: 'standalone'; readonly sessionId?: string };

/** The display fields of one structured question page, without tool behavior or its title. */
export interface TranscriptQuestion {
  readonly context?: string;
  readonly type: string;
  readonly options?: ReadonlyArray<{ readonly title: string; readonly description?: string }>;
}

/** One visible message. Its seq and key are its stable durable anchor. */
export interface TranscriptRecord {
  readonly seq: number;
  readonly key: string;
  readonly kind: 'text' | 'question' | 'answer';
  readonly sender: TranscriptSender;
  readonly text: string;
  readonly question?: TranscriptQuestion;
  /** True when the record exceeded its per-record budget and only an anchor is in the page. */
  readonly truncated?: boolean;
  /** The serialized record length, so a recovery plan can be framed. */
  readonly characters?: number;
}

/** Resolve the actual sender of a received agent message from its durable source. */
export type ReceivedSenderResolver = (source: Record<string, unknown>) => TranscriptSender | undefined;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The visible text of one message: text blocks only, in order, with no reasoning or calls. */
function visibleText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (record(block) && block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
  }
  return parts.join('\n\n').trim();
}

/** The message identity the durable event carries, when it records one. */
function messageKey(data: unknown, fallback: string): string {
  return record(data) && typeof data.id === 'string' && data.id.length > 0 ? data.id : fallback;
}

/** Fold the conversation's structured question pages at one immutable event cut. */
export function foldQuestionRounds(sessionId: string, events: readonly unknown[], cut?: number): readonly QuestionRound[] {
  const index = new QuestionIndex();
  const admissible: Array<{ type: string; seq: number; data: unknown }> = [];
  for (const event of events) {
    if (record(event) && typeof event.type === 'string' && typeof event.seq === 'number' && record(event.data)
      && (cut === undefined || event.seq <= cut)) {
      admissible.push({ type: event.type, seq: event.seq, data: event.data });
    }
  }
  index.applyAll(sessionId, admissible);
  return index.getRounds(sessionId);
}

/** Sanitize one displayed question page into display fields only. */
function questionOf(page: QuestionRound['pages'][number]['page']): TranscriptQuestion {
  const options = page.options === undefined ? undefined : page.options.map(option => ({
    title: option.title,
    ...(option.description === undefined ? {} : { description: option.description }),
  }));
  return {
    ...(page.context === undefined ? {} : { context: page.context }),
    type: page.type,
    ...(options === undefined ? {} : { options }),
  };
}

export interface TranscriptProjectionOptions {
  /** The exclusive observation cut: no event after this durable position is folded or shown. */
  readonly cut?: number;
  /** Pre-folded rounds, when the caller already folded at the same cut. */
  readonly rounds?: readonly QuestionRound[];
}

/**
 * Project one conversation's visible transcript, oldest first, at one immutable cut.
 *
 * A continuation page passes the cut from its cursor, so a question revision committed
 * after that cut cannot change the anchors or the content the reader already paged
 * through. A fresh tail read omits the cut and includes the revision.
 *
 * @param sessionId - the conversation the events belong to.
 * @param events - its durable events, in log order.
 * @param received - resolves the sender of a received agent message.
 * @param options - the immutable cut and any rounds already folded at it.
 * @returns every visible record inside the cut, ordered by its durable position.
 */
export function projectTranscript(
  sessionId: string,
  events: readonly unknown[],
  received: ReceivedSenderResolver,
  options: TranscriptProjectionOptions = {},
): TranscriptRecord[] {
  const cut = options.cut;
  const inside = cut === undefined ? events : events.filter(event => record(event) && typeof event.seq === 'number' && event.seq <= cut);
  const rounds = options.rounds ?? foldQuestionRounds(sessionId, inside);
  const records: TranscriptRecord[] = [];
  const questions = rounds.filter(round => round.pages.length > 0).map(round => round.pages.map(page => page.page.question));
  for (const raw of inside) {
    if (!record(raw) || typeof raw.type !== 'string' || typeof raw.seq !== 'number') continue;
    if (raw.type === 'user/message') {
      const data = record(raw.data) ? raw.data : undefined;
      const source = data !== undefined && record(data.source) ? data.source : undefined;
      if (data === undefined || source === undefined) continue;
      const text = visibleText(data.content);
      if (source.kind === 'user') {
        if (text.length === 0) continue;
        const answer = questions.some(ask => isAnswerReply(ask, text));
        records.push({ seq: raw.seq, key: 'user:' + messageKey(data, String(raw.seq)), kind: answer ? 'answer' : 'text', sender: { kind: 'human' }, text });
        continue;
      }
      // A received agent message is the only other user-role source that is visible;
      // runtime context, notices, instructions, and inbox-only material are excluded.
      if (source.kind === 'task-message' || source.kind === 'agent-message') {
        const sender = received(source);
        if (sender === undefined || text.length === 0) continue;
        records.push({ seq: raw.seq, key: 'user:' + messageKey(data, String(raw.seq)), kind: 'text', sender, text });
      }
      continue;
    }
    if (raw.type === 'assistant/message') {
      const message = record(raw.data) && record(raw.data.message) ? raw.data.message : undefined;
      if (message === undefined) continue;
      const text = visibleText(message.content);
      // A wholly nonvisible assistant event does not count toward a page.
      if (text.length === 0) continue;
      records.push({ seq: raw.seq, key: 'assistant:' + messageKey(message, String(raw.seq)), kind: 'text', sender: { kind: 'assistant' }, text });
    }
  }
  for (const round of rounds) {
    for (const page of round.pages) {
      records.push({
        seq: page.sequence,
        key: 'question:' + page.questionId + ':' + page.contentRevision,
        kind: 'question',
        sender: { kind: 'assistant' },
        text: page.page.question,
        question: questionOf(page.page),
      });
    }
  }
  // A question page and a tool event may share a position; the key keeps the order total.
  records.sort((left, right) => left.seq - right.seq || left.key.localeCompare(right.key));
  return records;
}

/** One opaque continuation over the visible transcript of a single conversation. */
export interface TranscriptCursor {
  readonly v: 1;
  readonly sessionId: string;
  /** The exclusive anchor: the page continues strictly before this visible record. */
  readonly before: number;
  readonly beforeKey: string;
  /** The newest visible record at observation, used to validate the cursor. */
  readonly tail: number;
  readonly tailKey: string;
  /** The last raw log event folded at observation: the immutable cut for continuations. */
  readonly cut: number;
}

export type CursorFailure = 'wrong-session' | 'invalidated';

/** Encode one cursor as the opaque string a tool returns. */
export function encodeTranscriptCursor(cursor: TranscriptCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

/** Decode one opaque cursor; a malformed value carries no meaning and is refused. */
export function decodeTranscriptCursor(value: string): TranscriptCursor | undefined {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!record(parsed)) return undefined;
    const { v, sessionId, before, beforeKey, tail, tailKey, cut } = parsed;
    if (v !== 1 || typeof sessionId !== 'string' || sessionId.length === 0) return undefined;
    if (!Number.isSafeInteger(before) || !Number.isSafeInteger(tail) || !Number.isSafeInteger(cut)) return undefined;
    if (typeof beforeKey !== 'string' || typeof tailKey !== 'string') return undefined;
    return { v: 1, sessionId, before: before as number, beforeKey, tail: tail as number, tailKey, cut: cut as number };
  } catch {
    return undefined;
  }
}

/**
 * Validate a cursor against the frozen projection at its own cut. A cursor for another
 * conversation is refused, and so is one whose anchor or cut no longer names the record
 * it named: the caller must read afresh rather than page across a rewritten log.
 */
export function checkTranscriptCursor(records: readonly TranscriptRecord[], cursor: TranscriptCursor): CursorFailure | undefined {
  const anchor = records.find(record => record.seq === cursor.before && record.key === cursor.beforeKey);
  if (anchor === undefined) return 'invalidated';
  const cut = records.find(record => record.seq === cursor.tail && record.key === cursor.tailKey);
  if (cut === undefined) return 'invalidated';
  return undefined;
}

export interface TranscriptPage {
  readonly records: readonly TranscriptRecord[];
  readonly next?: TranscriptCursor;
}

/**
 * The newest eligible records before the exclusive anchor, oldest first within the page.
 * Every page stays a contiguous suffix of the frozen cut, so a concurrent append can
 * neither create a gap nor repeat a message, and a later tail read includes the append.
 */
export function selectTranscriptPage(
  sessionId: string,
  records: readonly TranscriptRecord[],
  input: { readonly limit: number; readonly cursor?: TranscriptCursor },
): TranscriptPage {
  const cursor = input.cursor;
  // The total order is (seq, key); a boundary inside one position stays inside it.
  const beforeAnchor = (value: TranscriptRecord, cursorValue: TranscriptCursor): boolean =>
    value.seq < cursorValue.before || (value.seq === cursorValue.before && value.key.localeCompare(cursorValue.beforeKey) < 0);
  const eligible = cursor === undefined
    ? records
    : records.filter(record => record.seq <= cursor.cut && beforeAnchor(record, cursor));
  const page = eligible.slice(Math.max(0, eligible.length - input.limit));
  if (page.length === 0) return { records: [] };
  const first = page[0]!;
  const tail = cursor === undefined ? records[records.length - 1]! : { seq: cursor.tail, key: cursor.tailKey };
  const cut = cursor === undefined ? (records[records.length - 1]?.seq ?? 0) : cursor.cut;
  return {
    records: page,
    next: { v: 1, sessionId, before: first.seq, beforeKey: first.key, tail: tail.seq, tailKey: tail.key, cut },
  };
}

/** One oversized record in a page, recoverable whole from its frozen identity and cut. */
export interface TranscriptContinuation {
  readonly seq: number;
  readonly key: string;
  readonly characters: number;
}

export interface ClippedTranscriptPage {
  readonly records: readonly TranscriptRecord[];
  readonly continuations: readonly TranscriptContinuation[];
  readonly dropped: number;
}

/** The record identity a page and its recovery share, so seq alone is never a handle. */
interface RecordAnchor {
  readonly seq: number;
  readonly key: string;
}

function anchorOf(recordValue: TranscriptRecord): RecordAnchor {
  return { seq: recordValue.seq, key: recordValue.key };
}

/** A displayable prefix for a record that cannot be carried whole. */
function stubOf(recordValue: TranscriptRecord): TranscriptRecord {
  return {
    ...recordValue,
    text: recordValue.text.slice(0, 200),
    ...(recordValue.question === undefined ? {} : { question: undefined }),
    truncated: true,
    characters: JSON.stringify(recordValue).length,
  };
}

/**
 * Fit a page while guaranteeing forward progress.
 *
 * A record larger than the per-record budget is replaced by a small anchor — never by a
 * fan-out of field descriptors — so a valid form with many long options still yields a
 * page with a recoverable record. The newest record is never dropped: the only visible
 * item always leaves either itself or its anchor.
 */
export function clipTranscriptPage(records: readonly TranscriptRecord[], budget: number, recordBudget = 2400): ClippedTranscriptPage {
  let page = records.map(value => structuredClone(value));
  const continuations = new Map<string, TranscriptContinuation>();
  const stubbed = (value: TranscriptRecord): TranscriptRecord => {
    if (JSON.stringify(value).length <= recordBudget) return value;
    const anchor = anchorOf(value);
    continuations.set(anchor.seq + ':' + anchor.key, { ...anchor, characters: JSON.stringify(value).length });
    return stubOf(value);
  };
  page = page.map(stubbed);
  let dropped = 0;
  // The final object is measured by the tool; here the records array alone must fit, and
  // only the newest record is protected from eviction.
  const size = (values: readonly TranscriptRecord[]): number => JSON.stringify(values).length;
  while (page.length > 1 && size(page) > budget) {
    page.shift();
    dropped += 1;
  }
  if (page.length === 1 && size(page) > budget && page[0]!.truncated !== true) {
    const only = page[0]!;
    continuations.set(only.seq + ':' + only.key, { ...anchorOf(only), characters: JSON.stringify(only).length });
    page = [stubOf(only)];
  }
  return {
    records: page,
    continuations: [...continuations.values()].filter(fragment =>
      page.some(record => record.seq === fragment.seq && record.key === fragment.key)),
    dropped,
  };
}

/** The visible record a continuation names by its exact identity, within the cut. */
export function transcriptRecordAt(records: readonly TranscriptRecord[], seq: number, key?: string): TranscriptRecord | undefined {
  return records.find(record => record.seq === seq && (key === undefined || record.key === key));
}
