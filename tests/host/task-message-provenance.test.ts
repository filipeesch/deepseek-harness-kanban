import { describe, expect, it } from 'vitest';
import { receivedMessageSender } from '../../src/host/task-message-provenance.js';

describe('durable task message provenance', () => {
  it('keeps a standalone origin after the sending session joins a card', () => {
    // The current binding says this session is a card conversation now; the durable
    // record still says the message was sent from a standalone chat.
    const sender = receivedMessageSender({ senderKind: 'standalone', senderSessionId: 'session' }, () => ({ taskId: 'task' }));
    expect(sender).toEqual({ kind: 'standalone', sessionId: 'session' });
  });

  it('keeps a card origin with its recorded task and agent', () => {
    expect(receivedMessageSender({ senderKind: 'card', senderTaskId: 'task', senderSessionId: 'session', senderAgent: 'agent' }, () => undefined))
      .toEqual({ kind: 'card', taskId: 'task', sessionId: 'session', agent: 'agent' });
  });

  it('falls back to current membership only for a legacy record without a kind', () => {
    expect(receivedMessageSender({ senderSessionId: 'session' }, () => ({ taskId: 'task' }))).toEqual({ kind: 'card', taskId: 'task', sessionId: 'session' });
    expect(receivedMessageSender({ senderSessionId: 'session' }, () => undefined)).toEqual({ kind: 'standalone', sessionId: 'session' });
  });
});