import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import { KanbanError, invariant } from '../../shared/errors.js';
import {
  checkTranscriptCursor,
  clipTranscriptPage,
  decodeTranscriptCursor,
  encodeTranscriptCursor,
  foldQuestionRounds,
  projectTranscript,
  selectTranscriptPage,
  transcriptRecordAt,
  type TranscriptRecord,
  type TranscriptSender,
} from '../../domain/transcript.js';
import { ConversationReadTracker, HostWorkMetrics } from '../host-metrics.js';
import {
  clipConversationDigest,
  DEFAULT_DIGEST_TURNS,
  foldConversationDigest,
  MAX_DIGEST_MATCHES,
  type ConversationDigest,
} from '../../domain/conversation-digest.js';
import type { QuestionRound } from '../../shared/types.js';
import type { AuthorizedConversation } from '../conversation-access.js';
import { normal, text } from './support.js';

/** The largest page a caller may request; the response budget still bounds the text. */
export const MAX_TRANSCRIPT_MESSAGES = 50;
/** The default page size, small enough for two diagnosis pages to read quickly. */
export const DEFAULT_TRANSCRIPT_MESSAGES = 20;
/** How many serialized characters the visible records of one response may carry. */
export const TRANSCRIPT_RESPONSE_CHARACTERS = 4800;
/** The whole rendered response must stay under the host's 8 KiB result prune threshold. */
export const TRANSCRIPT_FRAGMENT_CHARACTERS = 1200;
/** The whole pretty-printed response stays below the host's 8 KiB result ceiling. */
export const TRANSCRIPT_RENDER_BUDGET = 7600;
function renderedLength(value: unknown): number {
  return JSON.stringify(value, null, 2).length;
}

/** Parse one optional digest time bound from ISO text or Unix milliseconds. */
function digestTime(value: unknown, label: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string' && value.trim().length > 0) {
    const trimmed = value.trim();
    if (/^-?\d+$/.test(trimmed)) return Number(trimmed);
    const parsed = Date.parse(trimmed);
    if (!Number.isNaN(parsed)) return parsed;
  }
  throw new KanbanError('INVALID_INPUT', label + ' must be an ISO 8601 timestamp or Unix epoch milliseconds.');
}

function digestMatches(value: unknown): string[] {
  if (value === undefined) return [];
  invariant(Array.isArray(value), 'INVALID_INPUT', 'matches must be a list of literal substrings.');
  invariant(value.length <= MAX_DIGEST_MATCHES, 'INVALID_INPUT', 'matches accepts at most ' + MAX_DIGEST_MATCHES + ' literal substrings.');
  return value.map((item, index) => {
    invariant(typeof item === 'string' && item.length > 0, 'INVALID_INPUT', 'matches[' + index + '] must be a non-empty literal string.');
    return item;
  });
}

function digestTurnLimit(value: unknown): number {
  if (value === undefined) return DEFAULT_DIGEST_TURNS;
  invariant(typeof value === 'number' && Number.isSafeInteger(value) && value >= 1, 'INVALID_INPUT', 'max_turns must be a positive whole number.');
  return value;
}

/** The metadata a card conversation read reports beside the messages, without any message body. */
export interface CardConversationView {
  readonly taskId: string;
  readonly agent?: string;
  readonly open: boolean;
  readonly columnId: string;
}

/** The conversation metadata a read reports: a card identity or the bare standalone kind. */
export type TranscriptConversationView =
  | ({ readonly kind: 'card' } & CardConversationView)
  | { readonly kind: 'standalone' };

export interface ConversationTranscriptPorts {
  /** The conversation's durable events. It never creates, wakes, or messages anything. */
  history(sessionId: string): Promise<readonly unknown[]>;
  /** Verify the actual caller and target; called again after the awaited read. */
  authorize(callerSessionId: string, targetSessionId: string): Promise<AuthorizedConversation | undefined>;
  /** The target's bindings and stage, from committed Hub state; card conversations only. */
  conversation(sessionId: string): CardConversationView | undefined;
  /** The actual sender of a received agent message, from durable provenance. */
  receivedSender(source: Record<string, unknown>): TranscriptSender | undefined;
  /** Shared work metrics for transcript projections; absent keeps tool-local timings. */
  workMetrics?: HostWorkMetrics;
  /** Shared read cap and counters; absent keeps tool-local counters. */
  readMetrics?: ConversationReadTracker;
  /** Subscribe to conversation deletion so cached projections are dropped; absent keeps no invalidation. */
  onForget?: (listener: (sessionId: string) => void) => () => void;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const PROJECTION_CACHE_TARGETS = 8;

interface CachedProjection { key: string; records: readonly TranscriptRecord[]; rounds: readonly QuestionRound[] }

/** Highest durable event sequence in one log, for the observation cut and cache key. */
function highestSeq(events: readonly unknown[]): number {
  let highest = 0;
  for (const event of events) {
    if (!record(event) || typeof event.seq !== 'number') continue;
    if (event.seq > highest) highest = event.seq;
  }
  return highest;
}

/** Stable object identities, held weakly, so a rewritten log with the same shape is not mistaken for the old one. */
const observedEventIds = new WeakMap<object, number>();
let nextObservedEventId = 1;
function eventIdentity(event: unknown): number {
  if (!record(event)) return 0;
  let id = observedEventIds.get(event);
  if (id === undefined) {
    id = nextObservedEventId;
    nextObservedEventId += 1;
    observedEventIds.set(event, id);
  }
  return id;
}
function logIdentity(events: readonly unknown[]): number {
  let hash = 2166136261;
  for (const event of events) {
    hash ^= eventIdentity(event);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** One conversation a caller can read without waking it, and without exporting it. */
export function conversationReadTools(ports: ConversationTranscriptPorts): ToolDefinition[] {
  const workMetrics = ports.workMetrics ?? new HostWorkMetrics();
  const readMetrics = ports.readMetrics ?? new ConversationReadTracker();
  const projections = new Map<string, CachedProjection>();
  const dropProjection = (sessionId: string): void => { projections.delete(sessionId); };
  ports.onForget?.(dropProjection);
  /** Project one target at one cut, reusing the last projection while the log and cut are unchanged. */
  const project = (sessionId: string, events: readonly unknown[], cut: number | undefined): TranscriptRecord[] => {
    const key = (cut === undefined ? 'all' : String(cut)) + ':' + highestSeq(events) + ':' + events.length + ':' + logIdentity(events);
    const cached = projections.get(sessionId);
    if (cached !== undefined && cached.key === key) {
      projections.delete(sessionId);
      projections.set(sessionId, cached);
      return cached.records as TranscriptRecord[];
    }
    const projected = workMetrics.time('transcript-project', () => {
      // Resolve each sender once per projection; the host lookup scans committed Hub state.
      const senders = new Map<string, TranscriptSender | undefined>();
      const received = (source: Record<string, unknown>): TranscriptSender | undefined => {
        const key = [source.senderKind, source.senderTaskId, source.senderSessionId, source.senderAgent].map(value => typeof value === 'string' ? value : '').join('|');
        if (senders.has(key)) return senders.get(key);
        const sender = ports.receivedSender(source);
        senders.set(key, sender);
        return sender;
      };
      const rounds = foldQuestionRounds(sessionId, events, cut);
      return {
        records: projectTranscript(sessionId, events, received, { ...(cut === undefined ? {} : { cut }), rounds }),
        rounds,
      };
    });
    const entry: CachedProjection = { key, ...projected };
    projections.set(sessionId, entry);
    while (projections.size > PROJECTION_CACHE_TARGETS) {
      const oldest = projections.keys().next().value;
      if (oldest === undefined) break;
      projections.delete(oldest);
    }
    return entry.records as TranscriptRecord[];
  };
  return [
    normal('read_conversation',
      'Read the latest visible messages of one Kanban card or standalone conversation by session ID, without waking it, messaging it, or starting a turn. Find a card conversation session ID with get_card, which lists each conversation of the card with its agent, open state, and stage ownership. This read is passive: each page selects the newest eligible messages and lists them oldest first. The caller chooses how many messages (limit) and can page backward with the returned next cursor (before); a new call without before reads the newest messages again. Counts and pages include only visible messages: human input, displayed structured questions and submitted answers, visible assistant text, and messages received from other agents with their actual sender. Tool calls, results, private reasoning, system instructions, notices, and automatic context are excluded. A record too large for one response appears as a truncated anchor with its serialized length, listed once under continuations with its exact seq and key; recover it whole with record_seq, record_key, record_offset, and the record_cut from the same response, concatenating the returned JSON fragments. The cut freezes the record identity and content, so a later revision cannot change what is recovered. Read the newest page with as large a limit as the question needs; page backward only to locate one specific record and never loop over the whole history; repeated reads by one conversation are capped. A card conversation or its delegated descendant reads only card conversations of its own Hub; a standalone chat reads any card conversation of any Hub and any other root standalone conversation. A delegated subagent of a card, a subagent chat, an unreadable session, and an unknown ID are refused. The result reports the target kind: a card identity with kind card, or only kind standalone. Reading never changes execution state.',
      {
        session_id: text('Conversation session ID: a card conversation as get_card lists it, or a root standalone conversation. A card caller reads only card conversations of its own Hub; a standalone caller reads any card conversation and any root standalone conversation. The identifier is not a grant by itself.', true),
        limit: { type: 'integer', description: 'How many visible messages the page returns. Defaults to ' + DEFAULT_TRANSCRIPT_MESSAGES + ' and is capped at ' + MAX_TRANSCRIPT_MESSAGES + '.' },
        before: text('The next cursor a previous page returned. Pages strictly older than that cursor, keeping the original page order and extent.'),
        record_seq: { type: 'integer', description: 'The seq of one continuations entry, read as whole-record JSON fragments.' },
        record_key: { type: 'string', description: 'The exact key of the continuations entry; seq alone is not a record identity.' },
        record_offset: { type: 'integer', description: 'Zero-based character offset inside the serialized record. Defaults to the first character.' },
        record_cut: { type: 'integer', description: 'The observation cut reported beside a continuation; keeps the recovered record on the same immutable projection.' },
      },
      async (args, exec) => {
        invariant(exec.agent, 'MISSING_SESSION', 'Reading a conversation requires an owning native conversation.');
        const callerSessionId = String(exec.agent.id);
        const sessionId = args.session_id.trim();
        invariant(sessionId.length > 0, 'INVALID_INPUT', 'Pass a nonblank conversation session ID.');
        if (args.record_seq !== undefined) {
          invariant(args.before === undefined, 'INVALID_INPUT', 'A record recovery names record_seq, its key, and an offset, not a page cursor.');
        }
        // Authorize before the history read: a denied call never touches target content.
        const authorized = await ports.authorize(callerSessionId, sessionId);
        if (authorized === undefined) throw denied();
        // A caller that loops over pages is refused before any history read. Whole-record
        // recovery fragments are exempt from the page allowance so a long record can always
        // be recovered whole, but a separate higher cap still bounds a looping recovery.
        if (args.record_seq !== undefined) {
          if (!readMetrics.allowRecovery(callerSessionId, sessionId)) {
            throw new KanbanError('READ_RATE_LIMITED', 'read_conversation record recovery was called too often by this conversation. Recover one record at a time and stop when the record is complete; the history itself was not read.');
          }
        } else if (!readMetrics.allow(callerSessionId, sessionId)) {
          throw new KanbanError('READ_RATE_LIMITED', 'read_conversation was called too often by this conversation. Read only the newest page with a larger limit, page backward only to locate one specific record, and stop paging when the recent messages answer the question; the history itself was not read.');
        }
        let events: readonly unknown[];
        try { events = await ports.history(sessionId); }
        catch { throw new KanbanError('CONVERSATION_UNAVAILABLE', 'The conversation history is unavailable; nothing was read.'); }
        if (exec.signal.aborted) throw new KanbanError('ABORTED', 'The read was canceled.');
        // Authorization is revalidated after the awaited read, before anything is returned.
        const current = await ports.authorize(callerSessionId, sessionId);
        if (!sameAuthorization(authorized, current)) throw denied();
        let conversation: TranscriptConversationView;
        if (current.kind === 'standalone') {
          conversation = { kind: 'standalone' };
        } else {
          const card = ports.conversation(sessionId);
          if (card === undefined) throw denied();
          conversation = { kind: 'card', ...card };
        }
        if (args.record_seq !== undefined) {
          invariant(typeof args.record_key === 'string' && args.record_key.length > 0, 'INVALID_INPUT', 'A record recovery requires the exact record_key from its continuation.');
          invariant(args.record_cut !== undefined, 'INVALID_INPUT', 'A record recovery requires the record_cut from the same response.');
          const cut = Math.trunc(args.record_cut);
          const records = project(sessionId, events, cut);
          const found = transcriptRecordAt(records, args.record_seq, args.record_key);
          if (found === undefined) throw new KanbanError('RECORD_NOT_FOUND', 'No visible record has that identity in this conversation at that cut.');
          // The serialized record is the recovery unit: every field, including each option
          // title and description, is recovered by concatenating fragments before parsing.
          const serialized = JSON.stringify(found);
          const offset = Math.min(Math.max(Math.trunc(args.record_offset ?? 0), 0), serialized.length);
          const response = (end: number) => ({
            sessionId, conversation,
            record: { seq: found.seq, key: found.key, characters: serialized.length, cut, offset, complete: end === serialized.length },
            text: serialized.slice(offset, end),
            ...(end < serialized.length ? { nextOffset: end } : {}),
          });
          let end = Math.min(serialized.length, offset + TRANSCRIPT_FRAGMENT_CHARACTERS);
          let result = response(end);
          while (end - offset > 1 && renderedLength(result) > TRANSCRIPT_RENDER_BUDGET) {
            end = offset + Math.floor((end - offset) / 2);
            result = response(end);
          }
          invariant(renderedLength(result) <= TRANSCRIPT_RENDER_BUDGET, 'TRANSCRIPT_METADATA_TOO_LARGE', 'Conversation metadata exceeds the result budget.');
          return result;
        }
        const cursor = args.before === undefined ? undefined : decodeTranscriptCursor(args.before);
        if (args.before !== undefined && cursor === undefined) throw new KanbanError('INVALID_CURSOR', 'The before cursor is malformed; read the newest page again.');
        if (cursor !== undefined && cursor.sessionId !== sessionId) throw new KanbanError('CURSOR_SESSION_MISMATCH', 'The cursor belongs to another conversation.');
        // A continuation folds the log at the cursor's raw observation cut, so a form
        // revision completed after that cut cannot change anchors or recovered text.
        const rawCut = cursor?.cut ?? highestSeq(events);
        const records = project(sessionId, events, rawCut === 0 ? undefined : rawCut);
        if (cursor !== undefined) {
          const failure = checkTranscriptCursor(records, cursor);
          if (failure !== undefined) throw new KanbanError('CURSOR_INVALIDATED', 'The conversation log changed since that cursor was issued; read the newest page again.');
        }
        const limit = Math.min(Math.max(Math.trunc(args.limit ?? DEFAULT_TRANSCRIPT_MESSAGES), 1), MAX_TRANSCRIPT_MESSAGES);
        const page = selectTranscriptPage(sessionId, records, { limit, ...(cursor === undefined ? {} : { cursor }) });
        const clipped = clipTranscriptPage(page.records, TRANSCRIPT_RESPONSE_CHARACTERS);
        const visibleTail = records.at(-1);
        const response = (messages: readonly TranscriptRecord[]) => {
          const oldest = messages[0];
          const hasMore = oldest !== undefined && records.some(record =>
            record.seq < oldest.seq || (record.seq === oldest.seq && record.key.localeCompare(oldest.key) < 0));
          return {
            sessionId, conversation, messages, returned: messages.length, hasMore,
            ...(hasMore && oldest !== undefined && visibleTail !== undefined ? { next: encodeTranscriptCursor({
              v: 1, sessionId,
              before: oldest.seq, beforeKey: oldest.key,
              tail: cursor?.tail ?? visibleTail.seq, tailKey: cursor?.tailKey ?? visibleTail.key,
              cut: rawCut,
            }) } : {}),
            continuations: clipped.continuations.flatMap(fragment =>
              messages.some(message => message.seq === fragment.seq && message.key === fragment.key)
                ? [{ ...fragment, cut: rawCut }] : []),
          };
        };
        // Size the actual rendered response, including the cursor and continuation cuts.
        // A large newest record already has a recoverable stub, so never evict it.
        let start = 0;
        let result = response(clipped.records);
        while (result.messages.length > 1 && renderedLength(result) > TRANSCRIPT_RENDER_BUDGET) {
          result = response(clipped.records.slice(++start));
        }
        invariant(renderedLength(result) <= TRANSCRIPT_RENDER_BUDGET, 'TRANSCRIPT_METADATA_TOO_LARGE', 'Conversation metadata exceeds the result budget.');
        return result;
      },
      true),
    normal('get_conversation_digest',
      'Report counts and metadata of one Kanban card or standalone conversation by session ID over an optional time window, without waking it, messaging it, starting a turn, or reading its tool results. It returns the turns with start, end, duration, and outcome (completed, aborted, or error; interrupted turns count as aborted, while blocked, max-tokens, and forked turns count as error), an aggregate turnOutcomes count (completed, aborted, error, unknown) and turnsDurationMs total duration for every turn in the window that survive clipping even when no turn entry is listed, the models selected, admitted visible human messages with their time and a bounded leading excerpt a visible read would show (a canceled queued message never counts), the calls made by each tool name including calls dispatched from inside another tool, the routes declared with destination and reason, counts of compactions, delegated-agent catalogs, and task messages sent, and for up to eight literal matches how many shell tool calls (bash, pwsh, shell) contained each. Matches inspect each shell call once from its raw command or cmd field, never serialized JSON and never the run_code wrapper program text, so a command run through a code-execution tool counts once at its shell dispatch. It never returns tool results, command text, or a message a visible read would not show. Authorization and refusal are the same as read_conversation: a card conversation reads only card conversations of its own Hub, a standalone chat reads any card conversation of any Hub and any root standalone conversation, and a delegated subagent of a card, a subagent chat, an unreadable session, and an unknown ID are refused before any history is read, with authorization checked again after the awaited read. A digest call shares the per-caller read allowance with read_conversation. The rendered result stays within the transcript response budget and states each omission with its count; when clipping, it keeps the newest human messages and routes, shortens excerpts and drops old turns first, and reports every dropped entry as omitted. Use it for the shape of a conversation instead of decompressing or parsing session files; delegated subagent sessions remain unreadable through it.',
      {
        session_id: text('Conversation session ID: a card conversation as get_card lists it, or a root standalone conversation. Same authorization as read_conversation; the identifier is not a grant by itself.', true),
        from: { oneOf: [{ type: 'string' }, { type: 'integer' }], description: 'Inclusive window start: ISO 8601 timestamp or Unix epoch milliseconds. Omit for the whole log.' },
        to: { oneOf: [{ type: 'string' }, { type: 'integer' }], description: 'Inclusive window end: ISO 8601 timestamp or Unix epoch milliseconds. Omit for the whole log.' },
        matches: { type: 'array', description: 'Up to ' + MAX_DIGEST_MATCHES + ' literal substrings; the result counts how many shell tool calls (bash, pwsh, shell) contained each, once per shell call from its raw command or cmd field and never the run_code wrapper program text, without returning any command text.', items: { type: 'string' } },
        max_turns: { type: 'integer', description: 'How many of the newest turns to list. Defaults to ' + DEFAULT_DIGEST_TURNS + '; omitted turns are counted.' },
      },
      async (args, exec) => {
        invariant(exec.agent, 'MISSING_SESSION', 'Reading a conversation requires an owning native conversation.');
        const callerSessionId = String(exec.agent.id);
        const sessionId = args.session_id.trim();
        invariant(sessionId.length > 0, 'INVALID_INPUT', 'Pass a nonblank conversation session ID.');
        const from = digestTime(args.from, 'from');
        const to = digestTime(args.to, 'to');
        if (from !== undefined && to !== undefined && from > to) throw new KanbanError('INVALID_INPUT', 'from must not be after to.');
        const matches = digestMatches(args.matches);
        const maxTurns = digestTurnLimit(args.max_turns);
        // Same authorization and same read allowance as read_conversation, checked before any history read.
        const authorized = await ports.authorize(callerSessionId, sessionId);
        if (authorized === undefined) throw denied();
        if (!readMetrics.allow(callerSessionId, sessionId)) {
          throw new KanbanError('READ_RATE_LIMITED', 'get_conversation_digest was called too often by this conversation. It shares the read allowance with read_conversation; ask only for the shape the diagnosis needs and stop when the recent window answers the question; the history itself was not read.');
        }
        let events: readonly unknown[];
        try { events = await ports.history(sessionId); }
        catch { throw new KanbanError('CONVERSATION_UNAVAILABLE', 'The conversation history is unavailable; nothing was read.'); }
        if (exec.signal.aborted) throw new KanbanError('ABORTED', 'The read was canceled.');
        const current = await ports.authorize(callerSessionId, sessionId);
        if (!sameAuthorization(authorized, current)) throw denied();
        let conversation: TranscriptConversationView;
        if (current.kind === 'standalone') {
          conversation = { kind: 'standalone' };
        } else {
          const card = ports.conversation(sessionId);
          if (card === undefined) throw denied();
          conversation = { kind: 'card', ...card };
        }
        let digest = workMetrics.time('digest-project', () => foldConversationDigest(events, {
          ...(from === undefined && to === undefined ? {} : { window: { ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) } }),
          ...(matches.length === 0 ? {} : { matches }),
          maxTurns,
          renderBudget: TRANSCRIPT_RENDER_BUDGET,
        }));
        const responseWith = (value: ConversationDigest) => ({ sessionId, conversation, ...value });
        if (renderedLength(responseWith(digest)) > TRANSCRIPT_RENDER_BUDGET) {
          digest = workMetrics.time('digest-project', () => clipConversationDigest(
            digest,
            TRANSCRIPT_RENDER_BUDGET,
            value => renderedLength(responseWith(value)),
          ));
        }
        const response = responseWith(digest);
        invariant(renderedLength(response) <= TRANSCRIPT_RENDER_BUDGET, 'TRANSCRIPT_METADATA_TOO_LARGE', 'Conversation metadata exceeds the result budget.');
        return response;
      },
      true),
  ];
}

/** Whether the post-read authorization still proves the same target kind and, for a card, the same Hub. */
function sameAuthorization(
  before: AuthorizedConversation,
  after: AuthorizedConversation | undefined,
): after is AuthorizedConversation {
  if (after === undefined || before.kind !== after.kind) return false;
  if (before.kind === 'card' && after.kind === 'card') return before.hubId === after.hubId;
  return true;
}

/** The one refusal an unknown and an unauthorized target share, exposing no target metadata. */
function denied(): KanbanError {
  return new KanbanError('CONVERSATION_ACCESS_DENIED', 'This conversation is not available under the current authorization. A card conversation reads only card conversations of its Hub; a standalone conversation reads card conversations and root standalone conversations; a session ID is not a grant by itself.');
}
