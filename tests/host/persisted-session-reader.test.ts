import { describe, expect, it, vi } from 'vitest';
import { createPersistedSessionReader } from '../../src/host/persisted-session-reader.js';

describe('persisted session reader', () => {
  it('awaits close on the success path', async () => {
    const close = vi.fn(async () => {});
    const read = vi.fn(async () => ({ events: [{ type: 'turn/start' }] }));
    const reader = createPersistedSessionReader({ open: async () => ({ read, close }) });
    await expect(reader.read('session')).resolves.toEqual({ events: [{ type: 'turn/start' }] });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('awaits close when the read fails', async () => {
    const close = vi.fn(async () => {});
    const reader = createPersistedSessionReader({ open: async () => ({ read: async () => { throw new Error('torn tail'); }, close }) });
    await expect(reader.read('session')).rejects.toThrow('torn tail');
    expect(close).toHaveBeenCalledTimes(1);
  });
});