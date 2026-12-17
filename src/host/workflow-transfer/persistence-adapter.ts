import type { SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session';
import type { SessionCopyPersistence } from './sessions.js';

/**
 * Adapt the DSH session persistence service to the narrow copy interface.
 *
 * The service is read through a getter because it is an optional injection: a host
 * composed without it reports the transfer of conversations as unavailable instead of
 * failing at startup.
 */

/** The subset of the persistence service the copy uses. */
export interface PersistenceService {
  open(id: SessionId, access: 'read', options?: { signal?: AbortSignal }): Promise<{
    readonly header: SessionHeader;
    readonly inheritedEventCount: number;
    read(offset?: number, length?: number): Promise<{ readonly events: readonly SessionEvent[] }>;
    close(): Promise<void>;
  }>;
  stat(id: SessionId, options?: { signal?: AbortSignal }): Promise<{ readonly eventCount?: number; readonly sizeBytes?: number } | undefined>;
  create(header: SessionHeader, options?: { signal?: AbortSignal; inheritedEventCount?: number }): Promise<{
    append(events: readonly SessionEvent[]): Promise<void>;
    flush(): Promise<void>;
    close(): Promise<void>;
  }>;
}

const READ_TIMEOUT_MS = 30_000;

export function createPersistenceAdapter(service: () => PersistenceService | undefined): SessionCopyPersistence {
  const require = (): PersistenceService => {
    const found = service();
    if (found === undefined) throw Object.assign(new Error('Session persistence is unavailable in this host.'), { code: 'TRANSFER_UNAVAILABLE' });
    return found;
  };
  return {
    async open(id) {
      const handle = await require().open(id as SessionId, 'read', { signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
      return {
        header: handle.header,
        inheritedEventCount: Number(handle.inheritedEventCount),
        read: async (offset, length) => ({ events: (await handle.read(offset, length)).events }),
        close: () => handle.close(),
      };
    },
    stat: async id => { const snapshot = await require().stat(id as SessionId, { signal: AbortSignal.timeout(READ_TIMEOUT_MS) }); return snapshot === undefined ? undefined : { ...(snapshot.eventCount === undefined ? {} : { eventCount: snapshot.eventCount }), ...(snapshot.sizeBytes === undefined ? {} : { sizeBytes: snapshot.sizeBytes }) }; },
    exists: async id => (await require().stat(id as SessionId)) !== undefined,
    create: async (header, options) => {
      const handle = await require().create(header, { inheritedEventCount: options.inheritedEventCount });
      return { append: events => handle.append(events), flush: () => handle.flush(), close: () => handle.close() };
    },
  };
}
