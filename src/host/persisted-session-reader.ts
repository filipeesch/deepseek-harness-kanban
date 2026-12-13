import { SessionId } from '@deepseek-ai/dsh-session';
import type { SessionEventsReader } from './session-history.js';

/** The read-only persistence handle surface this reader uses; teardown is awaited. */
export interface PersistedReadHandle {
  read(offset?: number): Promise<{ readonly events: readonly unknown[] }>;
  close(): Promise<void>;
}

export interface PersistedReadPersistence {
  open(id: SessionId, access: 'read'): Promise<PersistedReadHandle>;
}

/**
 * Read a conversation's persisted log through the read-only handle, closing it on the
 * success and failure paths so a repeated reconciliation never leaks a handle.
 */
export function createPersistedSessionReader(persistence: PersistedReadPersistence): SessionEventsReader {
  return {
    async read(sessionId) {
      const handle = await persistence.open(SessionId(sessionId), 'read');
      try {
        return { events: (await handle.read(0)).events };
      } finally {
        await handle.close();
      }
    },
  };
}