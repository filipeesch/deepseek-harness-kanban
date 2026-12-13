import { describe, expect, it, vi } from 'vitest';
import { createTaskMessageDelivery } from '../../src/host/task-message-delivery.js';
import type { TaskMessageDelivery } from '../../src/shared/task-message.js';

const delivery = (overrides: Partial<TaskMessageDelivery> = {}): TaskMessageDelivery => ({
  requestId: 'r1', senderSessionId: 'sender', senderKind: 'standalone', text: 'Body', summary: 'Summary',
  ...overrides,
});

const agent = { id: 'target' } as never;

describe('native task message delivery seam', () => {
  it('awaits host policy after resolve and dedupe, then steers once', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const events = vi.fn(async () => { await gate; return []; });
    const steer = vi.fn();
    const deliver = createTaskMessageDelivery({
      resolveAgent: async () => agent,
      pending: () => false,
      events,
      steer: (_agent, _message) => { steer(); },
    });
    const verify = vi.fn(async () => {});
    const pending = deliver.deliver('target', delivery({ verify }));
    await vi.waitFor(() => expect(events).toHaveBeenCalled());
    // While the native read is in flight, no policy check and no steer happened yet.
    expect(verify).not.toHaveBeenCalled();
    expect(steer).not.toHaveBeenCalled();
    release();
    await pending;
    expect(verify).toHaveBeenCalledTimes(1);
    expect(steer).toHaveBeenCalledTimes(1);
  });

  it('does not steer when the awaited policy revokes or the recipient check refuses', async () => {
    const steer = vi.fn();
    const deliver = createTaskMessageDelivery({
      resolveAgent: async () => agent,
      pending: () => false,
      events: async () => [],
      steer: (_agent, _message) => { steer(); },
    });
    await expect(deliver.deliver('target', delivery({ verify: async () => { throw new Error('revoked'); } }))).rejects.toThrow('revoked');
    await expect(deliver.deliver('target', delivery({ assertCurrent: () => { throw new Error('replaced'); } }))).rejects.toThrow('replaced');
    expect(steer).not.toHaveBeenCalled();
  });
});

describe('existing native admission guarantees', () => {
  it('does not repeat a canceled inbox insertion after a restart', async () => {
    const steer = vi.fn();
    const message = delivery();
    const port = createTaskMessageDelivery({
      resolveAgent: async () => agent,
      pending: () => false,
      events: async () => [{ type: 'agent/inbox/spliced', data: {
        target: 'next-step', start: 0, outcome: 'canceled',
        inserted: [{ id: 'm1', role: 'user', content: [{ type: 'text', text: 'Body' }], source: { kind: 'task-message', requestId: message.requestId } }],
      } }],
      steer,
    });
    await port.deliver('target', message);
    expect(steer).not.toHaveBeenCalled();
  });

  it('does not remember a failed steer as a successful delivery', async () => {
    const steer = vi.fn().mockImplementationOnce(() => { throw new Error('admission failed'); });
    const port = createTaskMessageDelivery({ resolveAgent: async () => agent, pending: () => false, events: async () => [], steer });
    await expect(port.deliver('target', delivery())).rejects.toThrow('admission failed');
    await port.deliver('target', delivery());
    expect(steer).toHaveBeenCalledTimes(2);
  });
});
