import { describe, expect, it } from 'vitest';
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session';
import { restoreSession, sessionLines, SESSION_MAX_LINE_BYTES, SESSION_PAGE_EVENTS, type SessionCopyPersistence } from '../../src/host/workflow-transfer/sessions.js';

const header = (id: string): SessionHeader => ({ version: 4, id, createdAt: 1, cwd: '/old/place', isSeeded: false } as unknown as SessionHeader);
const events = (count: number): SessionEvent[] => Array.from({ length: count }, (_, seq) => ({ seq, type: 'note', data: { text: 'event ' + String(seq) } }) as unknown as SessionEvent);

/** An in-memory persistence: logs by id, with the open handles' read, close, and failure counts. */
function memory(logs: Map<string, { header: SessionHeader; events: SessionEvent[] }>, trace: { closed: number; reads: number } = { closed: 0, reads: 0 }): SessionCopyPersistence {
  return {
    async open(id) {
      const log = logs.get(id)!;
      return { header: log.header, inheritedEventCount: 0, async read(offset, length) { trace.reads += 1; return { events: log.events.slice(offset, offset + length) }; }, async close() { trace.closed += 1; } };
    },
    async stat(id) { const log = logs.get(id); return log === undefined ? undefined : { eventCount: log.events.length }; },
    async exists(id) { return logs.has(id); },
    async create(created) {
      const log = { header: created, events: [] as SessionEvent[] };
      logs.set(created.id, log);
      return { async append(batch) { log.events.push(...batch); }, async flush() {}, async close() {} };
    },
  };
}
async function collect(source: AsyncIterable<Uint8Array>): Promise<Uint8Array[]> { const out: Uint8Array[] = []; for await (const chunk of source) out.push(chunk); return out; }
async function* from(chunks: Uint8Array[]): AsyncGenerator<Uint8Array> { for (const chunk of chunks) yield chunk; }

describe('session copy', () => {
  it('round-trips a log larger than one page and closes the read handle', async () => {
    const source = new Map([['s1', { header: header('s1'), events: events(SESSION_PAGE_EVENTS * 2 + 7) }]]);
    const trace = { closed: 0, reads: 0 };
    const chunks = await collect(sessionLines(memory(source, trace), 's1'));
    expect(trace.closed).toBe(1);
    expect(trace.reads).toBe(4);
    const target = new Map<string, { header: SessionHeader; events: SessionEvent[] }>();
    const result = await restoreSession(memory(target), from(chunks), { sessionId: 's1' });
    expect(result.eventCount).toBe(SESSION_PAGE_EVENTS * 2 + 7);
    expect(target.get('s1')!.events).toEqual(source.get('s1')!.events);
  });

  it('rewrites the working directory of the restored header only', async () => {
    const source = new Map([['s1', { header: header('s1'), events: events(3) }]]);
    const chunks = await collect(sessionLines(memory(source), 's1'));
    const target = new Map<string, { header: SessionHeader; events: SessionEvent[] }>();
    await restoreSession(memory(target), from(chunks), { sessionId: 's1', rewriteHeader: value => ({ ...value, cwd: '/new/place' }) });
    expect(target.get('s1')!.header.cwd).toBe('/new/place');
    expect(target.get('s1')!.events).toEqual(source.get('s1')!.events);
  });

  it('survives chunk boundaries inside a line', async () => {
    const source = new Map([['s1', { header: header('s1'), events: events(5) }]]);
    const whole = Buffer.concat(await collect(sessionLines(memory(source), 's1')));
    const pieces = Array.from({ length: Math.ceil(whole.length / 7) }, (_, index) => whole.subarray(index * 7, index * 7 + 7));
    const target = new Map<string, { header: SessionHeader; events: SessionEvent[] }>();
    await restoreSession(memory(target), from(pieces), { sessionId: 's1' });
    expect(target.get('s1')!.events).toHaveLength(5);
  });

  it('never replaces a conversation that already exists', async () => {
    const source = new Map([['s1', { header: header('s1'), events: events(2) }]]);
    const chunks = await collect(sessionLines(memory(source), 's1'));
    const target = new Map([['s1', { header: header('s1'), events: events(9) }]]);
    await expect(restoreSession(memory(target), from(chunks), { sessionId: 's1' })).rejects.toMatchObject({ code: 'TRANSFER_SESSION_EXISTS' });
    expect(target.get('s1')!.events).toHaveLength(9);
  });

  it('refuses a log with no newline in a bounded time and memory, instead of rescanning it for ever', async () => {
    const head = Buffer.from(JSON.stringify({ kind: 'session', header: header('s1'), inheritedEventCount: 0 }) + '\n');
    const filler = Buffer.alloc(1024 * 1024, 0x61);
    const target = new Map<string, { header: SessionHeader; events: SessionEvent[] }>();
    let sent = 0;
    const endless = (async function* () { yield head; for (;;) { sent += filler.length; yield filler; } })();
    const started = performance.now();
    await expect(restoreSession(memory(target), endless, { sessionId: 's1' })).rejects.toMatchObject({ code: 'TRANSFER_INVALID_DOCUMENT' });
    // It stops soon after the bound instead of consuming whatever the source offers.
    expect(sent).toBeLessThanOrEqual(SESSION_MAX_LINE_BYTES + 2 * filler.length);
    expect(performance.now() - started).toBeLessThan(5000);
    expect(target.get('s1')!.events).toEqual([]);
  });

  it('still reads a large legitimate line and lines that straddle chunks', async () => {
    const big = { seq: 0, type: 'note', data: { text: 'x'.repeat(3 * 1024 * 1024) } } as unknown as SessionEvent;
    const rest = events(3).map(event => ({ ...event, seq: event.seq + 1 }) as SessionEvent);
    const source = new Map<string, { header: SessionHeader; events: SessionEvent[] }>([['s1', { header: header('s1'), events: [big, ...rest] }]]);
    const whole = Buffer.concat(await collect(sessionLines(memory(source), 's1')));
    const pieces = Array.from({ length: Math.ceil(whole.length / 100_003) }, (_, index) => whole.subarray(index * 100_003, index * 100_003 + 100_003));
    const target = new Map<string, { header: SessionHeader; events: SessionEvent[] }>();
    await restoreSession(memory(target), from(pieces), { sessionId: 's1' });
    expect(target.get('s1')!.events).toHaveLength(4);
    expect(target.get('s1')!.events[0]).toEqual(big);
  });

  it('refuses a truncated log', async () => {
    const source = new Map([['s1', { header: header('s1'), events: events(4) }]]);
    const text = Buffer.concat(await collect(sessionLines(memory(source), 's1'))).toString('utf8').trimEnd().split('\n');
    const cut = text.slice(0, -1);
    cut.pop();
    await expect(restoreSession(memory(new Map()), from([Buffer.from(cut.join('\n') + '\n')]), { sessionId: 's1' })).rejects.toMatchObject({ code: 'TRANSFER_INVALID_DOCUMENT' });
  });

  it('refuses a header that names another session', async () => {
    const source = new Map([['s1', { header: header('s1'), events: events(1) }]]);
    const chunks = await collect(sessionLines(memory(source), 's1'));
    await expect(restoreSession(memory(new Map()), from(chunks), { sessionId: 'other' })).rejects.toMatchObject({ code: 'TRANSFER_INVALID_DOCUMENT' });
  });

  it('stops the export between pages when the revalidation fails', async () => {
    const source = new Map([['s1', { header: header('s1'), events: events(SESSION_PAGE_EVENTS * 3) }]]);
    const trace = { closed: 0, reads: 0 };
    let calls = 0;
    const guard = async (): Promise<void> => { calls += 1; if (calls === 2) throw new Error('task changed'); };
    await expect(collect(sessionLines(memory(source, trace), 's1', guard))).rejects.toThrow('task changed');
    expect(trace.closed).toBe(1);
    expect(trace.reads).toBe(1);
  });
});
