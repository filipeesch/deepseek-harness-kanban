import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttentionCoordinator, MAX_READ_RETRIES, sameConversationFacts, type AttentionCoordinatorOptions, type AttentionTask } from '../../src/host/attention.js';
import type { ConversationFacts } from '../../src/shared/types.js';
import { NO_PENDING_USER_WORK } from '../../src/shared/types.js';
import { pendingUserWork } from '../../src/domain/pending-user-work.js';

const tasks = (...sessionIds: string[]): AttentionTask[] => [{ id: 't1', sessionIds }];
function facts(overrides: Partial<ConversationFacts> = {}): ConversationFacts {
  return { running: false, background: [], pending: NO_PENDING_USER_WORK, settledTurn: null, ...overrides };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
const coordinators: AttentionCoordinator[] = [];
function fixture(overrides: Partial<AttentionCoordinatorOptions> = {}) {
  const values = new Map<string, ConversationFacts>();
  const source = { read: vi.fn(async (sessionId: string) => values.get(sessionId) ?? facts()) };
  const runPendingWork = vi.fn(async () => {});
  const onChange = vi.fn();
  const report = vi.fn();
  const coordinator = new AttentionCoordinator({
    source, tasks: () => tasks('s1'),
    runPendingWork, onChange, report, debounceMs: 50, ...overrides,
  });
  coordinators.push(coordinator);
  return { coordinator, source, values, runPendingWork, onChange, report };
}
afterEach(() => { for (const coordinator of coordinators.splice(0)) coordinator.dispose(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('conversation facts cache', () => {
  it('reuses one read per conversation until it is invalidated', async () => {
    const f = fixture({ tasks: () => tasks('s1', 's2') });
    await f.coordinator.project();
    await f.coordinator.project();
    expect(f.source.read).toHaveBeenCalledTimes(2);
    f.coordinator.invalidate('s1');
    await f.coordinator.project();
    expect(f.source.read.mock.calls.filter(([id]) => id === 's1')).toHaveLength(2);
    expect(f.source.read.mock.calls.filter(([id]) => id === 's2')).toHaveLength(1);
    f.coordinator.invalidate();
    await f.coordinator.project();
    expect(f.source.read.mock.calls.filter(([id]) => id === 's1')).toHaveLength(3);
    expect(f.source.read.mock.calls.filter(([id]) => id === 's2')).toHaveLength(2);
  });

  it('awaits only the requested conversations on an explicit refresh', async () => {
    const f = fixture({ tasks: () => tasks('s1', 's2') });
    await f.coordinator.project();
    f.source.read.mockClear();
    const projected = await f.coordinator.refresh(['s2']);
    expect(projected.s2).toEqual(facts());
    expect(f.source.read).toHaveBeenCalledTimes(1);
    expect(f.source.read).toHaveBeenCalledWith('s2');
  });

  it('refreshes the requested conversation without waiting for a cold unrelated one', async () => {
    const gate = deferred<ConversationFacts>();
    const source = { read: vi.fn((sessionId: string) => sessionId === 's1' ? gate.promise : Promise.resolve(facts())) };
    const f = fixture({ tasks: () => tasks('s1', 's2'), source });
    const projected = await f.coordinator.refresh(['s2']);
    expect(projected.s2).toEqual(facts());
    expect(projected.s1).toBeUndefined();
    expect(source.read).toHaveBeenCalledWith('s2');
  });

  it('re-reads a touched idle conversation on the debounce and publishes each edge', async () => {
    vi.useFakeTimers();
    const f = fixture();
    expect((await f.coordinator.project()).s1).toEqual(facts());
    f.onChange.mockClear();
    f.values.set('s1', facts({ pending: pendingUserWork(['native-question']) }));
    f.coordinator.touch('s1');
    await vi.advanceTimersByTimeAsync(50);
    expect(f.onChange).toHaveBeenCalledOnce();
    expect(f.coordinator.present().s1?.pending.kinds).toEqual(['native-question']);
    f.values.set('s1', facts());
    f.coordinator.touch('s1');
    await vi.advanceTimersByTimeAsync(50);
    expect(f.onChange).toHaveBeenCalledTimes(2);
    expect(f.coordinator.present().s1?.pending).toEqual(NO_PENDING_USER_WORK);
  });

  it('publishes reconciled batches before a slow conversation resolves', async () => {
    vi.useFakeTimers();
    const values = new Map<string, ConversationFacts>();
    const gates = new Map<string, ReturnType<typeof deferred<ConversationFacts>>>();
    const source = { read: vi.fn((sessionId: string) => gates.get(sessionId)?.promise ?? Promise.resolve(values.get(sessionId) ?? facts())) };
    const f = fixture({ tasks: () => tasks('s1', 's2', 's3', 's4', 's5'), source });
    for (const sessionId of ['s1', 's2', 's3', 's4', 's5']) values.set(sessionId, facts({ running: true }));
    await f.coordinator.project();
    for (const sessionId of ['s1', 's2', 's3', 's4', 's5']) gates.set(sessionId, deferred<ConversationFacts>());
    f.onChange.mockClear();
    await vi.advanceTimersByTimeAsync(2_000);
    // The FIRST conversation hangs; the other workers must still start and publish.
    for (const sessionId of ['s2', 's3', 's4', 's5']) gates.get(sessionId)!.resolve(facts());
    await vi.advanceTimersByTimeAsync(0);
    expect(f.onChange).toHaveBeenCalled();
    const callsBeforeSlowRead = f.onChange.mock.calls.length;
    gates.get('s1')!.resolve(facts());
    await vi.advanceTimersByTimeAsync(0);
    expect(f.onChange.mock.calls.length).toBeGreaterThan(callsBeforeSlowRead);
  });

  it('re-reads only the active conversations on each reconcile tick, never an idle unchanged one', async () => {
    // Counts source reads, never time. Idle conversations with no event cannot change, so a tick
    // that read them would be avoidable work; running ones are the only reads a tick needs.
    vi.useFakeTimers();
    const ids = Array.from({ length: 10 }, (_, index) => 's' + index);
    const running = new Set(['s0', 's1', 's2']);
    const source = { read: vi.fn(async (sessionId: string) => facts({ running: running.has(sessionId) })) };
    const f = fixture({ tasks: () => tasks(...ids), source });
    await f.coordinator.project();
    expect(source.read).toHaveBeenCalledTimes(ids.length);
    source.read.mockClear();
    for (let tick = 1; tick <= 3; tick += 1) {
      await vi.advanceTimersByTimeAsync(2_000);
      expect(source.read).toHaveBeenCalledTimes(running.size * tick);
    }
    expect(new Set(source.read.mock.calls.map(([id]) => id))).toEqual(running);
  });

  it('prunes conversations no longer present on the board', async () => {
    const f = fixture({ tasks: () => tasks('s1', 's2') });
    await f.coordinator.project();
    expect(f.source.read).toHaveBeenCalledTimes(2);
    await f.coordinator.project(tasks('s1'));
    await f.coordinator.project(tasks('s1'));
    expect(f.source.read.mock.calls.filter(([id]) => id === 's2')).toHaveLength(1);
  });

  it('never returns a stale read after dispose', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.coordinator.touch();
    expect(vi.getTimerCount()).toBe(1);
    f.coordinator.dispose();
    expect(vi.getTimerCount()).toBe(0);
    expect(await f.coordinator.project()).toEqual({});
    expect(f.source.read).not.toHaveBeenCalled();
  });
});

describe('per-conversation projection', () => {
  it('keeps every conversation separate instead of aggregating by task', async () => {
    const f = fixture({ tasks: () => tasks('s1', 's2') });
    f.values.set('s1', facts({ running: true, pending: pendingUserWork(['native-question']) }));
    f.values.set('s2', facts({ background: [{ kind: 'job', label: 'Run tests' }], settledTurn: { seq: 4, outcome: 'error' } }));
    expect(await f.coordinator.project()).toEqual({
      s1: { running: true, background: [], pending: { kinds: ['native-question'], queuedPrompts: 0 }, settledTurn: null },
      s2: { running: false, background: [{ kind: 'job', label: 'Run tests' }], pending: NO_PENDING_USER_WORK, settledTurn: { seq: 4, outcome: 'error' } },
    });
  });

  it('keeps pending user work per conversation instead of inheriting it across the task', async () => {
    const f = fixture({ tasks: () => tasks('s1', 's2') });
    f.values.set('s2', facts({ pending: pendingUserWork(['decision-question']) }));
    expect((await f.coordinator.project()).s2?.pending).toEqual({ kinds: ['decision-question'], queuedPrompts: 0 });
    const projected = await f.coordinator.project();
    expect(projected.s1?.pending).toEqual(NO_PENDING_USER_WORK);
    expect(f.source.read).toHaveBeenCalledTimes(2);
  });
});

describe('conversation fact comparison', () => {
  const base = { s1: facts({ settledTurn: { seq: 1, outcome: 'ok' as const } }) };
  it('treats equal facts as unchanged and any durable difference as changed', () => {
    expect(sameConversationFacts(base, structuredClone(base))).toBe(true);
    expect(sameConversationFacts(base, { s1: facts({ settledTurn: { seq: 2, outcome: 'ok' } }) })).toBe(false);
    expect(sameConversationFacts(base, { s1: facts({ settledTurn: { seq: 1, outcome: 'error' } }) })).toBe(false);
    expect(sameConversationFacts(base, { s1: { ...base.s1, running: true } })).toBe(false);
    expect(sameConversationFacts(base, { s1: facts({ background: [{ kind: 'job', label: 'Run tests' }] }) })).toBe(false);
    expect(sameConversationFacts(base, { s1: facts({ pending: pendingUserWork(['queued-prompt'], 1) }) })).toBe(false);
    expect(sameConversationFacts(base, { s1: facts({ pending: pendingUserWork(['queued-prompt'], 2) }) })).toBe(false);
    expect(sameConversationFacts(base, {})).toBe(false);
  });
});

describe('failed native reads', () => {
  it('keeps the last known facts instead of flickering a presented indicator', async () => {
    const f = fixture();
    f.values.set('s1', facts({ background: [{ kind: 'schedule', label: 'Wake later' }], settledTurn: { seq: 3, outcome: 'ok' } }));
    expect((await f.coordinator.project()).s1?.settledTurn?.seq).toBe(3);
    f.source.read.mockRejectedValueOnce(new Error('Transient read failure'));
    f.coordinator.invalidate();
    expect((await f.coordinator.project()).s1?.settledTurn?.seq).toBe(3);
    expect((await f.coordinator.project()).s1?.background).toHaveLength(1);
    expect(f.report).not.toHaveBeenCalled();
  });

  it('republishes when a failed read recovers to different facts', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.values.set('s1', facts({ background: [{ kind: 'job', label: 'Run tests' }] }));
    expect((await f.coordinator.project()).s1?.background).toHaveLength(1);
    f.source.read.mockRejectedValueOnce(new Error('Transient read failure'));
    f.coordinator.invalidate();
    expect((await f.coordinator.project()).s1?.background).toHaveLength(1);
    f.source.read.mockResolvedValue(facts());
    await vi.advanceTimersByTimeAsync(2_000);
    expect(f.onChange).toHaveBeenCalledOnce();
    expect((await f.coordinator.project()).s1).toEqual(facts());
    expect(vi.getTimerCount()).toBe(0);
  });

  it('recovers a transient read failure on the bounded reconcile without another event', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.source.read.mockRejectedValueOnce(new Error('Transient read failure')).mockResolvedValue(facts());
    expect((await f.coordinator.project()).s1).toEqual(facts());
    expect(f.onChange).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(f.source.read).toHaveBeenCalledTimes(2);
    // The recovered read equals the already published idle facts, so no redundant publish happens.
    expect(f.onChange).not.toHaveBeenCalled();
    expect((await f.coordinator.project()).s1).toEqual(facts());
    expect(vi.getTimerCount()).toBe(0);
  });

  it('bounds a permanently failing read and retries it after a new activity edge', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.source.read.mockRejectedValue(new Error('Read unavailable'));
    expect((await f.coordinator.project()).s1).toEqual(facts());
    for (let index = 1; index < MAX_READ_RETRIES; index += 1) await vi.advanceTimersByTimeAsync(2_000);
    expect(f.source.read).toHaveBeenCalledTimes(MAX_READ_RETRIES);
    expect(vi.getTimerCount()).toBe(0);
    f.source.read.mockResolvedValue(facts({ running: true }));
    f.coordinator.touch('s1');
    await vi.advanceTimersByTimeAsync(50);
    expect((await f.coordinator.project()).s1?.running).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('does not let a late old rejection evict a newer successful read', async () => {
    const f = fixture();
    const old = deferred<ConversationFacts>();
    f.source.read.mockImplementationOnce(() => old.promise).mockResolvedValue(facts({ background: [{ kind: 'job', label: 'Run tests' }] }));
    const first = f.coordinator.project();
    f.coordinator.invalidate();
    const fresh = await f.coordinator.project();
    old.reject(new Error('Late old rejection'));
    // The late rejection falls back to the newer successful facts, not to the empty failure value.
    expect((await first).s1?.background).toHaveLength(1);
    expect(fresh.s1?.background).toHaveLength(1);
    expect((await f.coordinator.project()).s1?.background).toHaveLength(1);
    expect(f.source.read).toHaveBeenCalledTimes(2);
  });
});

describe('bounded reconcile', () => {
  it('self-heals a missed activity edge within two seconds', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.values.set('s1', facts({ running: true }));
    expect((await f.coordinator.project()).s1?.running).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    f.values.set('s1', facts());
    await vi.advanceTimersByTimeAsync(1_999);
    expect(f.onChange).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.onChange).toHaveBeenCalledOnce();
    expect((await f.coordinator.project()).s1?.running).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not publish quiet ticks and keeps reconciling while active', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.values.set('s1', facts({ background: [{ kind: 'job', label: 'Run tests' }] }));
    expect((await f.coordinator.project()).s1?.background).toHaveLength(1);
    expect(f.onChange).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(f.onChange).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(f.onChange).not.toHaveBeenCalled();
  });

  it('clears an early true read on the idle edge and stops the reconcile timer', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.values.set('s1', facts({ running: true }));
    expect((await f.coordinator.project()).s1?.running).toBe(true);
    f.values.set('s1', facts());
    f.coordinator.touch('s1');
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(50);
    expect(f.onChange).toHaveBeenCalledOnce();
    expect((await f.coordinator.project()).s1?.running).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops reconciling on dispose', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.values.set('s1', facts({ running: true }));
    await f.coordinator.project();
    expect(vi.getTimerCount()).toBe(1);
    f.coordinator.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('coalesced activity refresh', () => {
  it('coalesces touches into one refresh and one change notification', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.coordinator.touch('s1');
    f.coordinator.touch('s1');
    f.coordinator.touch();
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(49);
    expect(f.runPendingWork).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.runPendingWork).toHaveBeenCalledOnce();
    expect(f.onChange).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reports a failed worktree refresh and still publishes the invalidation', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const failure = new Error('Memory retry failure');
    f.runPendingWork.mockRejectedValueOnce(failure);
    f.coordinator.touch();
    await vi.advanceTimersByTimeAsync(50);
    expect(f.report).toHaveBeenCalledWith(failure);
    expect(f.onChange).toHaveBeenCalledOnce();
  });

  it('ignores a late refresh after close without publishing or reading', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const retry = deferred<void>();
    f.runPendingWork.mockImplementationOnce(() => retry.promise);
    f.coordinator.touch();
    await vi.advanceTimersByTimeAsync(50);
    f.coordinator.dispose();
    retry.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.onChange).not.toHaveBeenCalled();
    expect(await f.coordinator.project()).toEqual({});
    expect(f.source.read).not.toHaveBeenCalled();
  });
});
