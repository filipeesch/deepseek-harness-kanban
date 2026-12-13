/** The sender of a received task message, from the durable record before current bindings. */
import type { TranscriptSender } from '../domain/transcript.js';

export interface ReceivedSourceFacts {
  readonly senderKind?: unknown;
  readonly senderTaskId?: unknown;
  readonly senderSessionId?: unknown;
  readonly senderAgent?: unknown;
}

/**
 * Resolve a received message's sender from its durable source. The recorded origin wins,
 * so a session adopted into a card later never relabels messages it already sent.
 */
export function receivedMessageSender(
  source: ReceivedSourceFacts,
  bySession: (sessionId: string) => { readonly taskId: string } | undefined,
): TranscriptSender | undefined {
  const taskId = typeof source.senderTaskId === 'string' && source.senderTaskId.length > 0 ? source.senderTaskId : undefined;
  const sessionId = typeof source.senderSessionId === 'string' && source.senderSessionId.length > 0 ? source.senderSessionId : undefined;
  if (source.senderKind === 'standalone') return { kind: 'standalone', ...(sessionId === undefined ? {} : { sessionId }) };
  if (source.senderKind === 'card' && taskId !== undefined) {
    const agent = typeof source.senderAgent === 'string' && source.senderAgent.length > 0 ? source.senderAgent : undefined;
    return { kind: 'card', taskId, ...(sessionId === undefined ? {} : { sessionId }), ...(agent === undefined ? {} : { agent }) };
  }
  // A legacy record without a sender kind falls back to current membership.
  const resolved = taskId ?? (sessionId === undefined ? undefined : bySession(sessionId)?.taskId);
  if (resolved === undefined) return { kind: 'standalone', ...(sessionId === undefined ? {} : { sessionId }) };
  return { kind: 'card', taskId: resolved, ...(sessionId === undefined ? {} : { sessionId }) };
}