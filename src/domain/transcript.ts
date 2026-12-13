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

/** The display fields of one structured question page, without tool behavior. */
export interface TranscriptQuestion {
  readonly question: string;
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

/** Fold the conversation's structured question pages at the same observation cut. */
function foldRounds(sessionId: string, events: readonly unknown[]): readonly QuestionRound[] {
  const index = new QuestionIndex();
  for (const event of events) {
    if (record(event) && typeof event.type === 'string' && typeof event.seq === 'number' && record(event.data)) {
      index.apply(sessionId, { type: event.type, seq: event.seq, data: event.data });
    }
  }
  return index.getRounds(sessionId);
}

/** Sanitize one displayed question page into display fields only. */
function questionOf(page: QuestionRound['pages'][number]['page']): TranscriptQuestion {
  const options = page.options === undefined ? undefined : page.options.map(option => ({
    title: option.title,
    ...(option.description === undefined ? {} : { description: option.description }),
  }));
  return {
    question: page.question,
    ...(page.context === undefined ? {} : { context: page.context }),
    type: page.type,
    ...(options === undefined ? {} : { options }),
  };
}

/**
 * Project one conversation's visible transcript, oldest first.
 *
 * @param sessionId - the conversation the events belong to.
 * @param events - its durable events, in log order.
 * @param received - resolves the sender of a received agent message.
 * @param rounds - the folded question rounds, when the caller already has them.
 * @returns every visible record, ordered by its durable position.
 */
export function projectTranscript(
  sessionId: string,
  events: readonly unknown[],
  received: ReceivedSenderResolver,
  rounds: readonly QuestionRound[] = foldRounds(sessionId, events),
): TranscriptRecord[] {
  const records: TranscriptRecord[] = [];
  const questions = rounds.filter(round => round.pages.length > 0).map(round => round.pages.map(page => page.page.question));
  for (const raw of events) {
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
  /** The observation cut: later appends never enter an older page of the same chain. */
  readonly tail: number;
  readonly tailKey: string;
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
    const { v, sessionId, before, beforeKey, tail, tailKey } = parsed;
    if (v !== 1 || typeof sessionId !== 'string' || sessionId.length === 0) return undefined;
    if (!Number.isSafeInteger(before) || !Number.isSafeInteger(tail)) return undefined;
    if (typeof beforeKey !== 'string' || typeof tailKey !== 'string') return undefined;
    return { v: 1, sessionId, before: before as number, beforeKey, tail: tail as number, tailKey };
  } catch {
    return undefined;
  }
}

/**
 * Validate a cursor against the observed projection. A cursor for another conversation
 * is refused, and so is one whose anchor or cut no longer names the record it named:
 * the caller must read afresh rather than page across a rewritten log.
 */
export function checkTranscriptCursor(records: readonly TranscriptRecord[], cursor: TranscriptCursor): CursorFailure | undefined {
  const anchor = records.find(record => record.seq === cursor.before);
  if (anchor === undefined || anchor.key !== cursor.beforeKey) return 'invalidated';
  const cut = records.find(record => record.seq === cursor.tail);
  if (cut === undefined || cut.key !== cursor.tailKey) return 'invalidated';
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
  const eligible = cursor === undefined
    ? records
    : records.filter(record => record.seq <= cursor.tail && record.seq < cursor.before);
  const page = eligible.slice(Math.max(0, eligible.length - input.limit));
  if (page.length === 0) return { records: [] };
  const first = page[0]!;
  const tail = cursor === undefined ? records[records.length - 1]! : { seq: cursor.tail, key: cursor.tailKey };
  return {
    records: page,
    next: { v: 1, sessionId, before: first.seq, beforeKey: first.key, tail: tail.seq, tailKey: tail.key },
  };
}

/** One visible record whose text did not fit the response and needs a content continuation. */
export interface TranscriptContinuation {
  readonly seq: number;
  readonly offset: number;
  readonly nextOffset: number;
  readonly characters: number;
}

export interface ClippedTranscriptPage {
  readonly records: readonly TranscriptRecord[];
  readonly continuations: readonly TranscriptContinuation[];
}

function renderedLength(records: readonly TranscriptRecord[]): number {
  return JSON.stringify(records).length;
}

/**
 * Fit one page inside the response budget without skipping or miscounting a message.
 *
 * A record that does not fit is clipped and reported as a continuation; an older
 * record that cannot fit leaves the page, and the page's next cursor still starts
 * before it, so the following page returns it. A message is never split into two.
 */
export function clipTranscriptPage(records: readonly TranscriptRecord[], budget: number): ClippedTranscriptPage {
  const page = [...records];
  const continuations: TranscriptContinuation[] = [];
  const note = (record: TranscriptRecord, nextOffset: number): void => {
    const at = continuations.findIndex(entry => entry.seq === record.seq);
    const entry = { seq: record.seq, offset: 0, nextOffset, characters: record.text.length };
    if (at < 0) continuations.push(entry);
    else continuations[at] = entry;
  };
  while (page.length > 1 && renderedLength(page) > budget) {
    const oldest = page[0]!;
    const over = renderedLength(page) - budget;
    const target = oldest.text.length - over - 64;
    if (target > 0) {
      page[0] = { ...oldest, text: oldest.text.slice(0, target) };
      note(oldest, target);
      continue;
    }
    // The oldest record cannot contribute enough text to matter; it leaves this page and
    // the cursor before the new oldest still returns it on the next page.
    page.shift();
  }
  if (page.length === 1 && renderedLength(page) > budget) {
    const only = page[0]!;
    const over = renderedLength(page) - budget;
    const target = Math.max(0, only.text.length - over - 64);
    if (target < only.text.length) {
      page[0] = { ...only, text: only.text.slice(0, target) };
      note(only, target);
    }
  }
  return { records: page, continuations };
}

/** The visible record a content continuation names, when it is still in the projection. */
export function transcriptRecordAt(records: readonly TranscriptRecord[], seq: number): TranscriptRecord | undefined {
  return records.find(record => record.seq === seq);
}
