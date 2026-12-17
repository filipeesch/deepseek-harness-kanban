import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session';
import { KanbanError } from '../../shared/errors.js';

/**
 * Copy one conversation through the public session persistence service.
 *
 * Export reads the stored log in bounded pages and emits JSON Lines: the header on
 * the first line, then one event per line. Import creates the session from that
 * header and appends the pages again, so the archive never depends on the private
 * on-disk format and the destination host validates every event it stores.
 */

/** The page size of one read or append, in events. */
export const SESSION_PAGE_EVENTS = 500;
/**
 * The most bytes serialized between two turns of the event loop. A count of events is not a
 * bound on work: one tool result can be megabytes, so a page of 500 of them is tens of
 * megabytes of `JSON.stringify` in a single synchronous unit. Serializing is therefore cut by
 * size as well, and the loop is yielded to whenever this much has been produced.
 */
export const SESSION_YIELD_BYTES = 256 * 1024;
/**
 * The longest single line a session log may hold. One line is one event, and the largest legitimate event
 * (a tool result) is a few megabytes, so a line past this is a damaged or hostile log, not a big event. The bound is
 * also what keeps the pending text small, because the text is held only until its newline arrives.
 */
export const SESSION_MAX_LINE_BYTES = 64 * 1024 * 1024;

/** Where the duration of one synchronous slice of work is recorded; absent records nothing. */
export interface SliceTimer { time<T>(kind: 'transfer-export' | 'transfer-import', work: () => T): T }

/** What the copy needs from one read handle. */
export interface SessionReadHandle {
  readonly header: SessionHeader;
  readonly inheritedEventCount: number;
  read(offset: number, length: number): Promise<{ readonly events: readonly SessionEvent[] }>;
  close(): Promise<void>;
}
/** What the copy needs from one write handle. */
export interface SessionWriteHandle {
  append(events: readonly SessionEvent[]): Promise<void>;
  flush(): Promise<void>;
  close(): Promise<void>;
}
/** The subset of the persistence service the copy uses; tests supply a fake. */
export interface SessionCopyPersistence {
  open(id: string, access: 'read'): Promise<SessionReadHandle>;
  stat(id: string): Promise<{ readonly eventCount?: number; readonly sizeBytes?: number } | undefined>;
  create(header: SessionHeader, options: { inheritedEventCount: number }): Promise<SessionWriteHandle>;
  exists(id: string): Promise<boolean>;
}

/** The first JSON line of one exported session. The last line states how many events preceded it. */
export interface ExportedSessionHeader { readonly kind: 'session'; readonly header: SessionHeader; readonly inheritedEventCount: number }

/**
 * Yield one session as JSON Lines text chunks, one page at a time.
 *
 * `beforePage` runs before every page so the exporter can revalidate the task and
 * abort the stream; it may throw. The handle is always closed.
 */
export async function* sessionLines(persistence: SessionCopyPersistence, sessionId: string, beforePage?: () => Promise<void>, timer?: SliceTimer): AsyncGenerator<Uint8Array> {
  const handle = await persistence.open(sessionId, 'read');
  try {
    let offset = 0;
    // The total is only known after reading, so pages are streamed and the count is
    // written in a trailing line instead of being promised up front.
    const head: ExportedSessionHeader = { kind: 'session', header: handle.header, inheritedEventCount: handle.inheritedEventCount };
    yield Buffer.from(JSON.stringify(head) + '\n', 'utf8');
    for (;;) {
      if (beforePage !== undefined) await beforePage();
      const page = await handle.read(offset, SESSION_PAGE_EVENTS);
      if (page.events.length === 0) break;
      let pending: string[] = [];
      let pendingBytes = 0;
      for (const event of page.events) {
        const line = timer === undefined ? JSON.stringify(event) : timer.time('transfer-export', () => JSON.stringify(event));
        pending.push(line);
        pendingBytes += line.length;
        // Cut by size, not by count: hand the bytes on and let the loop run before more is serialized.
        if (pendingBytes >= SESSION_YIELD_BYTES) {
          yield Buffer.from(pending.join('\n') + '\n', 'utf8');
          pending = []; pendingBytes = 0;
          await new Promise<void>(resolve => setImmediate(resolve));
        }
      }
      offset += page.events.length;
      if (pending.length > 0) yield Buffer.from(pending.join('\n') + '\n', 'utf8');
      // The end of a page is a turn boundary too.
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    yield Buffer.from(JSON.stringify({ kind: 'end', eventCount: offset }) + '\n', 'utf8');
  } finally { await handle.close(); }
}

/**
 * Restore one session from its JSON Lines text, which a caller supplies in pieces.
 *
 * The session is created before its events are appended, in pages. A session that
 * already exists is refused so an import can never replace a conversation. A log
 * whose end line disagrees with the events read is refused as truncated.
 */
export async function restoreSession(persistence: SessionCopyPersistence, source: AsyncIterable<Uint8Array>, expect: { sessionId: string; rewriteHeader?: (header: SessionHeader) => SessionHeader; timer?: SliceTimer }): Promise<{ eventCount: number }> {
  const decoder = new TextDecoder();
  let buffer = '';
  let header: SessionHeader | undefined;
  let inherited = 0;
  let writer: SessionWriteHandle | undefined;
  let pending: SessionEvent[] = [];
  let count = 0;
  let ended: number | undefined;
  // Bytes parsed since the event loop last ran. The source may hand over chunks without ever
  // waiting on I/O, so the loop bounds its own synchronous work instead of relying on it.
  let sinceYield = 0;
  const flushPage = async (): Promise<void> => {
    if (pending.length === 0) return;
    if (writer === undefined) throw new KanbanError('TRANSFER_INVALID_DOCUMENT', 'The session log for "' + expect.sessionId + '" has events before its header.');
    await writer.append(pending);
    pending = [];
  };
  const handleLine = async (line: string): Promise<void> => {
    if (line.trim() === '') return;
    sinceYield += line.length;
    if (sinceYield >= SESSION_YIELD_BYTES) { sinceYield = 0; await new Promise<void>(resolve => setImmediate(resolve)); }
    const parse = (): { kind?: string; header?: SessionHeader; inheritedEventCount?: number; eventCount?: number } => JSON.parse(line) as { kind?: string; header?: SessionHeader; inheritedEventCount?: number; eventCount?: number };
    const value = expect.timer === undefined ? parse() : expect.timer.time('transfer-import', parse);
    if (header === undefined) {
      if (value.kind !== 'session' || value.header === undefined) throw new KanbanError('TRANSFER_INVALID_DOCUMENT', 'The session log for "' + expect.sessionId + '" does not start with its header.');
      if (value.header.id !== expect.sessionId) throw new KanbanError('TRANSFER_INVALID_DOCUMENT', 'The session log "' + expect.sessionId + '" carries the header of another session.');
      header = expect.rewriteHeader === undefined ? value.header : expect.rewriteHeader(value.header);
      inherited = typeof value.inheritedEventCount === 'number' ? value.inheritedEventCount : 0;
      if (await persistence.exists(expect.sessionId)) throw new KanbanError('TRANSFER_SESSION_EXISTS', 'Conversation "' + expect.sessionId + '" already exists in this installation and was not replaced.');
      writer = await persistence.create(header, { inheritedEventCount: inherited });
      return;
    }
    if (value.kind === 'end') { ended = value.eventCount; return; }
    pending.push(value as unknown as SessionEvent);
    count += 1;
    if (pending.length >= SESSION_PAGE_EVENTS) await flushPage();
  };
  try {
    for await (const chunk of source) {
      const text = decoder.decode(chunk, { stream: true });
      // Only the new text is searched for a newline: rescanning everything held so far would make a log
      // with no newline cost quadratic time, which is the whole point of the line bound below.
      let from = 0;
      let newline = text.indexOf('\n', from);
      while (newline >= 0) {
        buffer += text.slice(from, newline);
        await handleLine(buffer);
        buffer = '';
        from = newline + 1;
        newline = text.indexOf('\n', from);
      }
      buffer += text.slice(from);
      if (buffer.length > SESSION_MAX_LINE_BYTES) throw new KanbanError('TRANSFER_INVALID_DOCUMENT', 'The session log for "' + expect.sessionId + '" has a line longer than ' + String(SESSION_MAX_LINE_BYTES) + ' bytes, so it is not a log this plugin wrote.');
    }
    buffer += decoder.decode();
    if (buffer.trim() !== '') await handleLine(buffer);
    await flushPage();
    if (header === undefined || writer === undefined) throw new KanbanError('TRANSFER_INVALID_DOCUMENT', 'The session log for "' + expect.sessionId + '" is empty.');
    if (ended !== count) throw new KanbanError('TRANSFER_INVALID_DOCUMENT', 'The session log for "' + expect.sessionId + '" is truncated: it ends after ' + String(count) + ' events but states ' + String(ended) + '.');
    await writer.flush();
    return { eventCount: count };
  } finally { if (writer !== undefined) await writer.close().catch(() => undefined); }
}
