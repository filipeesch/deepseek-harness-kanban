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
  const rounds = options.rounds ?? foldRounds(sessionId, inside);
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

/** One field of a visible record that a bounded response could not carry whole. */
export type TranscriptField = 'text' | 'context' | 'option-title' | 'option';

/** One recoverable fragment of a visible record, keyed by its field and option index. */
export interface TranscriptContinuation {
  readonly seq: number;
  readonly field: TranscriptField;
  /** The option position for a question option description; absent for text and context. */
  readonly option?: number;
  readonly offset: number;
  readonly nextOffset: number;
  readonly characters: number;
}

export interface ClippedTranscriptPage {
  readonly records: readonly TranscriptRecord[];
  readonly continuations: readonly TranscriptContinuation[];
  /** How many oldest records left this page for the next one; the caller must not skip them. */
  readonly dropped: number;
}

function renderedLength(records: readonly TranscriptRecord[]): number {
  return JSON.stringify(records).length;
}

type FieldSlot = { field: TranscriptField; option?: number; length(): number; clip(keep: number): void };

/** The mutable working copy one page is clipped in; the exported records stay immutable. */
interface MutableRecord {
  seq: number;
  key: string;
  kind: 'text' | 'question' | 'answer';
  sender: TranscriptSender;
  text: string;
  question?: { question: string; context?: string; type: string; options?: Array<{ title: string; description?: string }> };
}

/** Every bounded field of one record, with its current retained length. */
function fieldsOf(recordValue: MutableRecord): FieldSlot[] {
  const slots: FieldSlot[] = [{
    field: 'text',
    length: () => recordValue.text.length,
    clip: keep => { recordValue.text = recordValue.text.slice(0, keep); },
  }];
  if (recordValue.question?.context !== undefined) {
    slots.push({
      field: 'context',
      length: () => recordValue.question!.context!.length,
      clip: keep => { recordValue.question!.context = recordValue.question!.context!.slice(0, keep); },
    });
  }
  for (const [index, option] of (recordValue.question?.options ?? []).entries()) {
    slots.push({
      field: 'option-title',
      option: index,
      length: () => recordValue.question!.options![index]!.title.length,
      clip: keep => { recordValue.question!.options![index]!.title = recordValue.question!.options![index]!.title.slice(0, keep); },
    });
    if (option.description === undefined) continue;
    slots.push({
      field: 'option',
      option: index,
      length: () => recordValue.question!.options![index]!.description!.length,
      clip: keep => { recordValue.question!.options![index]!.description = recordValue.question!.options![index]!.description!.slice(0, keep); },
    });
  }
  return slots;
}

/**
 * Fit one page inside the response budget without skipping or miscounting a message.
 *
 * A record whose bounded fields do not fit keeps a prefix and reports a continuation
 * for each clipped field; the serialized response includes escaping and structured
 * display fields, so the budget counts what the caller actually receives. A record
 * whose fields are exhausted leaves the page, and the caller advances the cursor from
 * the oldest delivered record so the dropped messages come back on the next page.
 */
export function clipTranscriptPage(records: readonly TranscriptRecord[], budget: number): ClippedTranscriptPage {
  const page = records.map(value => structuredClone(value) as MutableRecord);
  const continuations = new Map<string, TranscriptContinuation>();
  const note = (recordValue: MutableRecord, slot: FieldSlot, keep: number, characters: number): void => {
    const id = recordValue.seq + ':' + slot.field + ':' + (slot.option ?? '');
    continuations.set(id, { seq: recordValue.seq, field: slot.field, ...(slot.option === undefined ? {} : { option: slot.option }), offset: 0, nextOffset: keep, characters });
  };
  let dropped = 0;
  for (let pass = 0; pass < 10_000; pass += 1) {
    const over = renderedLength(page) - budget;
    if (over <= 0 || page.length === 0) break;
    const oldest = page[0]!;
    const slots = fieldsOf(oldest).filter(slot => slot.length() > 0);
    if (slots.length === 0) {
      if (page.length > 1) { page.shift(); dropped += 1; continue; }
      break;
    }
    const slot = slots.sort((left, right) => right.length() - left.length())[0]!;
    const characters = slot.length();
    const keep = Math.max(0, characters - over - 32);
    if (keep <= 0 && page.length > 1) {
      page.shift();
      dropped += 1;
      continue;
    }
    slot.clip(keep);
    note(oldest, slot, keep, characters);
    if (keep >= characters) break;
  }
  return { records: page, continuations: [...continuations.values()], dropped };
}

/** The visible record a content continuation names, when it is still in the projection. */
export function transcriptRecordAt(records: readonly TranscriptRecord[], seq: number): TranscriptRecord | undefined {
  return records.find(record => record.seq === seq);
}
