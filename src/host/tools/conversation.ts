import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import { KanbanError, invariant } from '../../shared/errors.js';
import {
  checkTranscriptCursor,
  clipTranscriptPage,
  decodeTranscriptCursor,
  encodeTranscriptCursor,
  projectTranscript,
  selectTranscriptPage,
  transcriptRecordAt,
  type TranscriptContinuation,
  type TranscriptField,
  type TranscriptRecord,
  type TranscriptSender,
} from '../../domain/transcript.js';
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
/** How many characters one recovered field continuation returns. */


/** The conversation metadata a read reports beside the messages, without any message body. */
export interface TranscriptConversationView {
  readonly taskId: string;
  readonly agent?: string;
  readonly open: boolean;
  readonly columnId: string;
}

export interface ConversationTranscriptPorts {
  /** The conversation's durable events. It never creates, wakes, or messages anything. */
  history(sessionId: string): Promise<readonly unknown[]>;
  /** Verify the actual caller and target; called again after the awaited read. */
  authorize(callerSessionId: string, targetSessionId: string): Promise<AuthorizedConversation | undefined>;
  /** The target's bindings and stage, from committed Hub state. */
  conversation(sessionId: string): TranscriptConversationView | undefined;
  /** The actual sender of a received agent message, from durable provenance. */
  receivedSender(source: Record<string, unknown>): TranscriptSender | undefined;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fieldValue(message: TranscriptRecord, field: TranscriptField, option: number | undefined): string | undefined {
  if (field === 'text') return message.text;
  if (field === 'context') return message.question?.context;
  if (field === 'option-title') return message.question?.options?.[option ?? -1]?.title;
  return message.question?.options?.[option ?? -1]?.description;
}

/** One conversation a caller can read without waking it, and without exporting it. */
export function conversationReadTools(ports: ConversationTranscriptPorts): ToolDefinition[] {
  return [
    normal('read_conversation',
      'Read the latest visible messages of one Kanban card conversation by session ID, without waking it, messaging it, or starting a turn. Find the session ID with get_card, which lists each conversation of the card with its agent, open state, and stage ownership. This read is passive: it returns what a person would see, newest messages first in the page but oldest-first inside it. The caller chooses how many messages (limit) and can page backward with the returned next cursor (before); a new call without before reads the newest messages again. Counts and pages include only visible messages: human input, displayed structured questions and submitted answers, visible assistant text, and messages received from other agents with their actual sender. Tool calls, results, private reasoning, system instructions, notices, and automatic context are excluded. A record too large for one response is clipped and reported in continuations; read each fragment with record_seq, record_field, and record_offset, passing the record_cut from the same response so a later revision cannot change it. Reading requires an authorized card conversation or a verified standalone conversation of the same Hub, and never changes execution state.',
      {
        session_id: text('Card conversation session ID, as get_card lists it. Reading is authorized for the caller\'s verified Hub only; the identifier is not a grant.', true),
        limit: { type: 'integer', description: 'How many visible messages the page returns. Defaults to ' + DEFAULT_TRANSCRIPT_MESSAGES + ' and is capped at ' + MAX_TRANSCRIPT_MESSAGES + '.' },
        before: text('The next cursor a previous page returned. Pages strictly older than that cursor, keeping the original page order and extent.'),
        record_seq: { type: 'integer', description: 'Read one field of one visible record from a continuations entry instead of a page.' },
        record_field: { type: 'string', description: 'The continuations entry field to recover: text, context, or option.' },
        record_option: { type: 'integer', description: 'The option index when record_field is option.' },
        record_offset: { type: 'integer', description: 'Zero-based character offset inside the record field. Defaults to the first character.' },
        record_cut: { type: 'integer', description: 'The observation cut reported beside a continuation; keeps the recovered fragment on the same immutable projection.' },
      },
      async (args, exec) => {
        invariant(exec.agent, 'MISSING_SESSION', 'Reading a conversation requires an owning native conversation.');
        const callerSessionId = String(exec.agent.id);
        const sessionId = args.session_id.trim();
        invariant(sessionId.length > 0, 'INVALID_INPUT', 'Pass a nonblank conversation session ID.');
        if (args.record_seq !== undefined) {
          invariant(args.before === undefined, 'INVALID_INPUT', 'A field recovery names record_seq and its offset, not a page cursor.');
        }
        // Authorize before the history read: a denied call never touches target content.
        const authorized = await ports.authorize(callerSessionId, sessionId);
        if (authorized === undefined) throw denied();
        let events: readonly unknown[];
        try { events = await ports.history(sessionId); }
        catch { throw new KanbanError('CONVERSATION_UNAVAILABLE', 'The conversation history is unavailable; nothing was read.'); }
        if (exec.signal.aborted) throw new KanbanError('ABORTED', 'The read was canceled.');
        // Authorization is revalidated after the awaited read, before anything is returned.
        const current = await ports.authorize(callerSessionId, sessionId);
        if (current === undefined || current.hubId !== authorized.hubId) throw denied();
        const conversation = ports.conversation(sessionId);
        if (conversation === undefined) throw denied();
        if (args.record_seq !== undefined) {
          const cut = args.record_cut === undefined ? undefined : Math.trunc(args.record_cut);
          const records = projectTranscript(sessionId, events, ports.receivedSender, cut === undefined ? {} : { cut });
          const found = transcriptRecordAt(records, args.record_seq);
          if (found === undefined) throw new KanbanError('RECORD_NOT_FOUND', 'No visible record has that sequence in this conversation at that cut.');
          const field: TranscriptField = args.record_field === 'context'
            ? 'context'
            : args.record_field === 'option' ? 'option' : args.record_field === 'option-title' ? 'option-title' : 'text';
          const option = field === 'option' || field === 'option-title' ? Math.trunc(args.record_option ?? 0) : undefined;
          const value = fieldValue(found, field, option);
          if (value === undefined) throw new KanbanError('RECORD_NOT_FOUND', 'That record has no such bounded field at that cut.');
          const offset = Math.min(Math.max(Math.trunc(args.record_offset ?? 0), 0), value.length);
          const end = Math.min(value.length, offset + TRANSCRIPT_FRAGMENT_CHARACTERS);
          // The fragment is the only payload: the caller already knows the field, and
          // shipping the whole record again would exceed the host's result budget.
          return {
            sessionId,conversation,
            record: { seq: found.seq, field, ...(option === undefined ? {} : { option }), offset, characters: value.length, cut: cut ?? null },
            text: value.slice(offset, end),
            ...(end < value.length ? { nextOffset: end } : {}),
          };
        }
        const cursor = args.before === undefined ? undefined : decodeTranscriptCursor(args.before);
        if (args.before !== undefined && cursor === undefined) throw new KanbanError('INVALID_CURSOR', 'The before cursor is malformed; read the newest page again.');
        if (cursor !== undefined && cursor.sessionId !== sessionId) throw new KanbanError('CURSOR_SESSION_MISMATCH', 'The cursor belongs to another conversation.');
        // A continuation folds the log at the cursor's raw observation cut, so a form
        // revision completed after that cut cannot change anchors or recovered text.
        const rawCut = cursor?.cut ?? events.reduce<number>((max, event) => {
          const seq = record(event) && typeof event.seq === 'number' ? event.seq : 0;
          return Math.max(max, seq);
        }, 0);
        const records = projectTranscript(sessionId, events, ports.receivedSender, rawCut === 0 ? {} : { cut: rawCut });
        if (cursor !== undefined) {
          const failure = checkTranscriptCursor(records, cursor);
          if (failure !== undefined) throw new KanbanError('CURSOR_INVALIDATED', 'The conversation log changed since that cursor was issued; read the newest page again.');
        }
        const limit = Math.min(Math.max(Math.trunc(args.limit ?? DEFAULT_TRANSCRIPT_MESSAGES), 1), MAX_TRANSCRIPT_MESSAGES);
        const page = selectTranscriptPage(sessionId, records, { limit, ...(cursor === undefined ? {} : { cursor }) });
        const clipped = clipTranscriptPage(page.records, TRANSCRIPT_RESPONSE_CHARACTERS);
        let delivered = clipped.records;
        let continuations = clipped.continuations;
        const visibleTail = records[records.length - 1];
        // The complete pretty-printed envelope, not just the records array, must fit the
        // host's 8 KiB result ceiling; older records leave for the next page, and the
        // cursor below anchors on the oldest record this response actually carried.
        const envelope = (messages: typeof delivered, fragments: typeof continuations): number => JSON.stringify({
          sessionId, conversation, messages, returned: messages.length, continuations: fragments,
        }, null, 2).length;
        while (delivered.length > 0 && envelope(delivered, continuations) > TRANSCRIPT_RENDER_BUDGET) {
          delivered = delivered.slice(1);
          continuations = continuations.filter(fragment => delivered.some(message => message.seq === fragment.seq));
        }
        const next = delivered.length === 0 ? undefined : {
          v: 1 as const, sessionId,
          before: delivered[0]!.seq, beforeKey: delivered[0]!.key,
          tail: cursor?.tail ?? (visibleTail?.seq ?? 0),
          tailKey: cursor?.tailKey ?? (visibleTail?.key ?? ''),
          cut: cursor?.cut ?? rawCut,
        };
        return {
          sessionId,conversation,
          messages: delivered,
          returned: delivered.length,
          hasMore: next !== undefined,
          ...(next === undefined ? {} : { next: encodeTranscriptCursor(next) }),
          continuations: clipped.continuations.map(continuation => ({ ...continuation, cut: cursor?.cut ?? rawCut })),
        };
      },
      true),
  ];
}

/** The one refusal an unknown and an unauthorized target share, exposing no target metadata. */
function denied(): KanbanError {
  return new KanbanError('CONVERSATION_ACCESS_DENIED', 'This conversation is not available under the current authorization. Reading requires a task conversation, or a standalone conversation verified in the same Hub; a session ID is not a grant.');
}
