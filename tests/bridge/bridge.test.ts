import { afterEach, describe, expect, it, vi } from 'vitest';
import { RemoteStream, carrierFailure, type RemoteStreamOptions } from '@deepseek-ai/dsh-api-gateway/client';
import type { ConnectionGeneration } from '@deepseek-ai/dsh-client-connection/client';
import type { RemoteStreamHandle } from '@deepseek-ai/dsh-typert-protocol';
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots';
import type { SessionStatus, SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session/client';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import { ClientBridge, unwrap, type BridgeRemote } from '../../src/client-bridge.js';
import type { KeyValueStorage } from '../../src/client/key-value-storage.js';
import type { ConversationFacts, FullHostSnapshot, HostSnapshot, HubTask, KanbanSnapshot, QuestionFeedFrame, QuestionRound } from '../../src/shared/types.js';
import { NO_PENDING_USER_WORK } from '../../src/shared/types.js';
function source<T>(initial: T) {
  let value = initial; const listeners = new Set<() => void>();
  const observable: HostObservable<T> = { getSnapshot: () => value, subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } };
  return { observable, set(next: T) { value = next; for (const listener of listeners) listener(); }, listeners };
}
class Feed<T> implements RemoteStreamHandle<T, never>, AsyncIterator<T> {
  private values: T[] = []; private done = false; private error: unknown;
  private waiter: { resolve: (value: IteratorResult<T>) => void; reject: (reason: unknown) => void } | undefined;
  push(value: T) { if (this.waiter) { this.waiter.resolve({ done: false, value }); this.waiter = undefined; } else this.values.push(value); }
  fail(error: unknown) { this.error = error; this.waiter?.reject(error); this.waiter = undefined; }
  send(_value: never): void { throw new Error('No uplink supported'); }
  end(): void { this.dispose(); }
  dispose(): void { this.done = true; this.waiter?.resolve({ done: true, value: undefined }); this.waiter = undefined; }
  next(): Promise<IteratorResult<T>> {
    if (this.values.length) return Promise.resolve({ done: false, value: this.values.shift()! });
    if (this.error) return Promise.reject(this.error);
    if (this.done) return Promise.resolve({ done: true, value: undefined });
    return new Promise((resolve, reject) => { this.waiter = { resolve, reject }; });
  }
  return(): Promise<IteratorResult<T>> { this.dispose(); return Promise.resolve({ done: true, value: undefined }); }
  [Symbol.asyncIterator](): AsyncIterator<T> { return this; }
}
const task = (id: string, sessionIds: string[], closedSessionIds: string[] = []): HubTask => ({ id, boardId: 'board', projectId: 'p', title: id, description: '', columnId: 'backlog', position: 0, sessionIds, closedSessionIds, effectiveCwd: '/project', worktree: null, operation: null, createdAt: '', updatedAt: '' });
function hostSnapshot(sequence = 1, conversations: Record<string, ConversationFacts> = {}): FullHostSnapshot {
  return { sequence, stateRevision: sequence, conversations, sharing: {}, state: { hubs: [{ id: 'hub', name: 'Hub', revision: sequence, projects: [], boards: [{ id: 'board', name: 'Board', workflowYaml: '', workflow: { name: 'Default', initialColumnId: 'backlog', columns: [{ id: 'backlog', name: 'Backlog' }], groups: [] }, createdAt: '2026-10-21T00:00:00Z', updatedAt: '2026-10-21T00:00:00Z' }], tasks: [task('t1', ['a', 'b']), task('t2', ['c'])], notes: [], createdAt: '2026-10-21T00:00:00Z', updatedAt: '2026-10-21T00:00:00Z' }], settings: { revision: 0 } } };
}
function closed(closedSessionIds: string[], conversations: Record<string, ConversationFacts> = {}, sequence = 1): FullHostSnapshot {
  const value = hostSnapshot(sequence, conversations);
  value.state.hubs[0]!.tasks[0] = task('t1', ['a', 'b'], closedSessionIds);
  return value;
}
function idle(): ConversationFacts { return { running: false, background: [], pending: NO_PENDING_USER_WORK, settledTurn: null }; }
function settled(seq: number, outcome: 'ok' | 'error' = 'ok', overrides: Partial<ConversationFacts> = {}): ConversationFacts {
  return { ...idle(), settledTurn: { seq, outcome }, ...overrides };
}
const round = (answered = false): QuestionRound => ({ id: 'round', sessionId: 'a', turnId: 'turn', pages: [{ callId: 'call', sequence: 1, page: { type: 'freetext', question: 'Which approach?' }, questionId: 'question:call', contentRevision: 0 }], complete: true, answered });
const alive = new Set<ClientBridge>();
afterEach(async () => { await Promise.all([...alive].map(bridge => bridge.dispose())); alive.clear(); });
function memoryStorage(): KeyValueStorage {
  const values = new Map<string, string>();
  return { get: key => values.get(key) ?? null, set: (key, value) => { if (value === null) values.delete(key); else values.set(key, value); } };
}
function fixture(options: { storage?: KeyValueStorage } = {}) {
  const status = source<SessionStatusSnapshot>(new Map());
  const generation = source<ConnectionGeneration | undefined>({ id: 1, host: { home: '/home' } });
  const feeds: Feed<HostSnapshot>[] = [];
  const questionFeeds: Feed<QuestionFeedFrame>[] = [];
  const remote: BridgeRemote = {
    kanban: {
      snapshot: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: hostSnapshot() } }),
      command: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: hostSnapshot(2) } }),
      sharing: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: hostSnapshot(2) } }),
      scriptedReview: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: { stage: { boardId: 'board', stageId: 'wait', stageIdentity: 'wait-key', name: 'Wait' }, version: { fingerprint: 'version', stageGeneration: 'generation', captured: true, directoryDependent: false }, code: 'echo test', language: 'bash', directory: 'task', source: { kind: 'inline' }, exits: { ok: 'done' }, env: [], params: [], approval: 'required', captured: { taskId: 't', entryId: 'entry', executionDirectory: '/project' } } } }),
      scriptedVariables: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: { env: [], variables: [] } } }),
      branches: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: ['main'] } }),
      modelCatalog: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: { default: { provider: 'deepseek', model: 'chat' }, providers: [], failures: [] } } }),
      mcpServers: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: ['atlassian', 'trino'] } }),
      answerQuestionRound: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: [] } }),
      requestQuestionRevision: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: { requestId: 'request-1' } } }),
      admitQuestionAnswer: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: [] } }),
      readTaskAttachment: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: { name: 'notes.txt', bytes: 3, origin: 'path', data: 'YWJj' } } }),
      saveQuestionAttachment: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: { id: 'att-1', name: 'notes.txt', bytes: 3 } } }),
      readQuestionAttachment: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: { name: 'notes.txt', data: 'YWJj' } } }),
      removeQuestionAttachment: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: undefined } }),

      worktreeDefault: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: { branchName: 'task', path: '' } } }),
      detectProject: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: { kind: 'git', projectPath: '/repo/apps/web', gitRootPath: '/repo', defaultBranch: 'main' } } }),
      sessionInspect: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: { observation: null } } }),
      sessionRepair: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: { backupPath: '/backups/s', renamed: 1 } } }),
      localDrive: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: { action: 'roots', discovery: { state: 'empty', locations: [] } } } }),
      questionsFollow: vi.fn((_request: { sessionId: string }, signal?: AbortSignal) => { const feed = new Feed<QuestionFeedFrame>(); questionFeeds.push(feed); signal?.addEventListener('abort', () => feed.dispose(), { once: true }); return feed; }),
      dismissQuestions: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: [] } }),
      saveQuestionDraft: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: null } }),
      follow: vi.fn((signal?: AbortSignal) => { const feed = new Feed<HostSnapshot>(); feeds.push(feed); signal?.addEventListener('abort', () => feed.dispose(), { once: true }); return feed; }),
    },
    $stream<Item>(options: RemoteStreamOptions<Item>) { return new RemoteStream({ generation: generation.observable }, options); },
  };
  const bridge = new ClientBridge(remote, status.observable, options.storage ? { storage: options.storage } : {});
  alive.add(bridge);
  return { bridge, remote, status, generation, feeds, questionFeeds };
}
function native(running = false, pending = false): SessionStatus {
  return { running, completionUnread: false, pendingInteraction: pending ? { key: 'pending', kind: 'approval', sessionId: 'a' as SessionId } : undefined };
}
function states(values: Array<[string, SessionStatus]>): SessionStatusSnapshot { return new Map(values.map(([id, value]) => [id as SessionId, value])); }
function last(notify: ReturnType<typeof vi.fn>): KanbanSnapshot { return notify.mock.calls.at(-1)?.[0] as KanbanSnapshot; }

describe('real native stream bridge', () => {
  it('unwraps native transport and plugin business errors independently', async () => {
    const f = fixture();
    expect(unwrap({ ok: true, value: { ok: true, value: 3 } })).toBe(3);
    expect(() => unwrap(carrierFailure('kanban/snapshot', new Error('offline')))).toThrow('offline');
    expect(() => unwrap({ ok: true, value: { ok: false, error: { code: 'BAD_COMMAND', message: 'Not allowed' } } })).toThrow('Not allowed');
    vi.mocked(f.remote.kanban.command).mockResolvedValue({ ok: true, value: { ok: false, error: { code: 'BAD_COMMAND', message: 'Not allowed' } } });
    await expect(f.bridge.api.command({ type: 'task.edit', taskId: 't1', title: 'Changed' })).rejects.toMatchObject({ code: 'BAD_COMMAND' });
    expect(await f.bridge.api.branches('t1')).toEqual(['main']);
    expect(f.remote.kanban.branches).toHaveBeenCalledWith({ taskId: 't1' });
  });
  it('reports a rejected command to its caller without replacing the board feed status', async () => {
    const f = fixture();
    vi.mocked(f.remote.kanban.command).mockResolvedValue({ ok: true, value: { ok: false, error: { code: 'FORK_LINEAGE_MISMATCH', message: 'Only a branch of a conversation of this task can be attached.' } } });
    await expect(f.bridge.api.command({ type: 'conversation.attach', taskId: 't1', parentSessionId: 'a', sessionId: 'ordinary' })).rejects.toMatchObject({ code: 'FORK_LINEAGE_MISMATCH' });
    expect(f.bridge.status.getSnapshot()).toEqual({ error: null });
  });
  it('keeps the board feed status when a requested read fails', async () => {
    const f = fixture(); const accepted = vi.fn(); f.bridge.api.subscribe(accepted); f.bridge.start();
    await vi.waitFor(() => expect(f.feeds).toHaveLength(1));
    f.feeds[0]!.push(hostSnapshot(3)); await vi.waitFor(() => expect(accepted.mock.calls.at(-1)?.[0].sequence).toBe(3));
    vi.mocked(f.remote.kanban.snapshot).mockResolvedValue({ ok: true, value: { ok: false, error: { code: 'SNAPSHOT_FAILED', message: 'The board could not be read.' } } });
    await expect(f.bridge.api.snapshot()).rejects.toMatchObject({ code: 'SNAPSHOT_FAILED' });
    // The failure is reported to the caller only; the board keeps the last received state.
    expect(f.bridge.status.getSnapshot()).toEqual({ error: null });
    expect(accepted.mock.calls.at(-1)?.[0].sequence).toBe(3);
  });
  it('keeps a terminal feed failure until the live feed delivers a frame again', async () => {
    const f = fixture(); f.bridge.start();
    await vi.waitFor(() => expect(f.feeds).toHaveLength(1));
    f.feeds[0]!.push(hostSnapshot(1));
    await vi.waitFor(() => expect(f.bridge.status.getSnapshot().error).toBeNull());
    f.feeds[0]!.fail(new Error('Host stream ended'));
    await vi.waitFor(() => expect(f.bridge.status.getSnapshot().error?.message).toBe('Host stream ended'));
    // A successful command applies its snapshot but cannot report the feed as available.
    await expect(f.bridge.api.command({ type: 'task.edit', taskId: 't1', title: 'Changed' })).resolves.toBeTruthy();
    expect(f.bridge.status.getSnapshot().error?.message).toBe('Host stream ended');
    // Only a frame from the restarted live feed clears it.
    f.bridge.retry(); await vi.waitFor(() => expect(f.feeds).toHaveLength(2));
    f.feeds[1]!.push(hostSnapshot(5));
    await vi.waitFor(() => expect(f.bridge.status.getSnapshot().error).toBeNull());
  });
  it('forwards the worktree default lookup and unwraps its result', async () => {
    const f = fixture();
    vi.mocked(f.remote.kanban.worktreeDefault).mockResolvedValueOnce({ ok: true, value: { ok: true, value: { kind: 'derived', branchName: 'fix-login', path: '/worktrees/fix-login' } } });
    await expect(f.bridge.api.worktreeDefault('t1')).resolves.toEqual({ kind: 'derived', branchName: 'fix-login', path: '/worktrees/fix-login' });
    expect(f.remote.kanban.worktreeDefault).toHaveBeenCalledWith({ taskId: 't1' });
  });

  it('uses native RemoteSnapshotStream with a baseline per physical generation and full-state updates', async () => {
    const f = fixture(); const accept = vi.fn(); f.bridge.api.subscribe(accept); f.bridge.start();
    await vi.waitFor(() => expect(f.feeds).toHaveLength(1));
    f.feeds[0]!.push(hostSnapshot(7)); await vi.waitFor(() => expect(accept.mock.calls.at(-1)?.[0].sequence).toBe(7));
    f.feeds[0]!.push(hostSnapshot(8)); await vi.waitFor(() => expect(accept.mock.calls.at(-1)?.[0].sequence).toBe(8));
    // A host process restart legitimately resets its sequence; a NEW baseline must replace it.
    f.bridge.retry(); await vi.waitFor(() => expect(f.feeds).toHaveLength(2));
    f.feeds[1]!.push(hostSnapshot(0)); await vi.waitFor(() => expect(accept.mock.calls.at(-1)?.[0].sequence).toBe(0));
    expect(f.bridge.status.getSnapshot()).toEqual({ error: null });
  });
  it('does not let stale unary snapshots overwrite newer stream state', async () => {
    const f = fixture(); f.bridge.start(); await vi.waitFor(() => expect(f.feeds).toHaveLength(1));
    const accept = vi.fn(); f.bridge.api.subscribe(accept); f.feeds[0]!.push(hostSnapshot(10));
    await vi.waitFor(() => expect(accept).toHaveBeenCalled());
    expect((await f.bridge.api.snapshot()).sequence).toBe(10);
  });
  it('asks for a fresh host snapshot when a conversation starts running', async () => {
    const f = fixture(); const accepted = vi.fn(); f.bridge.api.subscribe(accepted); f.bridge.start();
    await vi.waitFor(() => expect(f.feeds).toHaveLength(1));
    const runningSnapshot = hostSnapshot(11, { a: { ...idle(), running: true } });
    vi.mocked(f.remote.kanban.snapshot).mockResolvedValue({ ok: true, value: { ok: true, value: runningSnapshot } });
    f.status.set(states([['a', native(true)]]));
    await vi.waitFor(() => expect(f.remote.kanban.snapshot).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(accepted.mock.calls.at(-1)?.[0].attention.t1?.running).toBe(true));
    f.status.set(states([['a', native(true, true)]]));
    await vi.waitFor(() => expect(accepted).toHaveBeenCalled());
    expect(f.remote.kanban.snapshot).toHaveBeenCalledTimes(1);
    expect(f.remote.kanban.snapshot).toHaveBeenCalledWith({ refreshSessionIds: ['a'] });
  });


  it('replays the snapshot it already holds to a late subscriber', async () => {
    const f = fixture(); f.bridge.start();
    await vi.waitFor(() => expect(f.feeds).toHaveLength(1));
    // Subscribe before the frame so acceptance is observable; a late one then replays it.
    const first = vi.fn();
    f.bridge.api.subscribe(first);
    f.feeds[0]!.push(hostSnapshot(7));
    await vi.waitFor(() => expect(first).toHaveBeenCalled());
    const listener = vi.fn();
    f.bridge.api.subscribe(listener);
    expect(listener).toHaveBeenCalledOnce();
    expect(listener.mock.calls[0]![0]).toMatchObject({ sequence: 7, state: { hubs: [{ id: 'hub' }] } });
  });

  it('merges an update that omits the unchanged board state', async () => {
    const f = fixture(); const accepted = vi.fn(); f.bridge.api.subscribe(accepted); f.bridge.start();
    await vi.waitFor(() => expect(f.feeds).toHaveLength(1));
    f.feeds[0]!.push(hostSnapshot(1));
    await vi.waitFor(() => expect(accepted).toHaveBeenCalled());
    const { state: _state, ...update } = hostSnapshot(2);
    f.feeds[0]!.push({ ...update, stateRevision: 1 });
    await vi.waitFor(() => expect(accepted.mock.calls.at(-1)?.[0].sequence).toBe(2));
    expect(accepted.mock.calls.at(-1)?.[0].state.hubs[0]!.id).toBe('hub');
  });

  it('recovers from a baseline that forgot the board state instead of presenting a stale board', async () => {
    const f = fixture(); f.bridge.start();
    await vi.waitFor(() => expect(f.feeds).toHaveLength(1));
    const { state: _state, ...baselineWithoutState } = hostSnapshot(1);
    f.feeds[0]!.push(baselineWithoutState);
    await vi.waitFor(() => expect(f.remote.kanban.snapshot).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(f.feeds).toHaveLength(2));
  });
  it('returns the exact command receipt even when a newer feed model supersedes its snapshot', async () => {
    const f = fixture(); const accepted = vi.fn(); f.bridge.api.subscribe(accepted); f.bridge.start();
    await vi.waitFor(() => expect(f.feeds).toHaveLength(1)); f.feeds[0]!.push(hostSnapshot(10));
    await vi.waitFor(() => expect(accepted).toHaveBeenCalled());
    const response = { ...hostSnapshot(9), commandReceipt: { kind: 'task' as const, id: 'created-exactly' } };
    vi.mocked(f.remote.kanban.command).mockResolvedValue({ ok: true, value: { ok: true, value: response } });
    const result = await f.bridge.api.command({ type: 'task.create', projectId: 'p', title: 'New', description: '' });
    expect(result.sequence).toBe(10); expect(result.commandReceipt).toEqual({ kind: 'task', id: 'created-exactly' });
    expect(accepted.mock.calls.at(-1)?.[0].commandReceipt).toBeUndefined();
    expect((await f.bridge.api.snapshot()).commandReceipt).toBeUndefined();
  });
  it('surfaces a terminal follow error while preserving the last board; disposing stops all callbacks', async () => {
    const f = fixture(); const accept = vi.fn(); f.bridge.api.subscribe(accept); f.bridge.start();
    await vi.waitFor(() => expect(f.feeds).toHaveLength(1)); f.feeds[0]!.push(hostSnapshot(5));
    await vi.waitFor(() => expect(accept).toHaveBeenCalled());
    f.feeds[0]!.fail(new Error('Host stream failed'));
    await vi.waitFor(() => expect(f.bridge.status.getSnapshot().error?.message).toBe('Host stream failed'));
    expect(accept.mock.calls.at(-1)?.[0].sequence).toBe(5);
    await f.bridge.dispose(); const calls = accept.mock.calls.length;
    f.status.set(states([['a', native(true, true)]])); expect(accept).toHaveBeenCalledTimes(calls);
    expect(f.status.listeners.size).toBe(0);
  });
  it('can retry after terminal failure by replacing the completed native supervisor', async () => {
    const f = fixture(); const accept = vi.fn(); f.bridge.api.subscribe(accept); f.bridge.start();
    await vi.waitFor(() => expect(f.feeds).toHaveLength(1));
    f.feeds[0]!.push(hostSnapshot(1)); await vi.waitFor(() => expect(accept).toHaveBeenCalled());
    f.feeds[0]!.fail(new Error('Terminal host fault'));
    await vi.waitFor(() => expect(f.bridge.status.getSnapshot().error).not.toBeNull());
    f.bridge.retry(); await vi.waitFor(() => expect(f.feeds).toHaveLength(2));
    f.feeds[1]!.push(hostSnapshot(2)); await vi.waitFor(() => expect(accept.mock.calls.at(-1)?.[0].sequence).toBe(2));
    expect(f.bridge.status.getSnapshot()).toEqual({ error: null });
  });
  it('stamps epochs only for accepted physical baselines, not updates or local attention notifications', async () => {
    const f = fixture(); const accepted = vi.fn(); f.bridge.api.subscribe(accepted);
    expect((await f.bridge.api.snapshot()).clientEpoch).toBe(0);
    f.bridge.start(); await vi.waitFor(() => expect(f.feeds).toHaveLength(1));
    f.feeds[0]!.push(hostSnapshot(7)); await vi.waitFor(() => expect(accepted.mock.calls.at(-1)?.[0].clientEpoch).toBe(1));
    f.status.set(states([['a', native(true, true)]]));
    expect(accepted.mock.calls.at(-1)?.[0].clientEpoch).toBe(1);
    f.feeds[0]!.push(hostSnapshot(8)); await vi.waitFor(() => expect(accepted.mock.calls.at(-1)?.[0].sequence).toBe(8));
    expect(accepted.mock.calls.at(-1)?.[0].clientEpoch).toBe(1);
    f.bridge.retry(); await vi.waitFor(() => expect(f.feeds).toHaveLength(2));
    f.feeds[1]!.push(hostSnapshot(0)); await vi.waitFor(() => expect(accepted.mock.calls.at(-1)?.[0]).toMatchObject({ clientEpoch: 2, sequence: 0 }));
  });
  it('gates only new rich-form submissions during active migration, not waiting or failed recovery', async () => {
    const f = fixture(); const current = hostSnapshot();
    current.state.hubs[0]!.tasks[0]!.operation = { id: 'operation', request: { kind: 'return' }, phase: 'waiting', previousDirectories: {}, switchedSessionIds: [], archivedSessionIds: [], gitCompleted: false, createdAt: '' };
    vi.mocked(f.remote.kanban.snapshot).mockResolvedValue({ ok: true, value: { ok: true, value: current } });
    await f.bridge.api.snapshot(); expect(() => f.bridge.assertSubmissionAllowed('a')).not.toThrow();
    current.state.hubs[0]!.tasks[0]!.operation.phase = 'switching';
    expect(() => f.bridge.assertSubmissionAllowed('a')).toThrow('switching project context');
    expect(() => f.bridge.assertSubmissionAllowed('c')).not.toThrow();
    current.state.hubs[0]!.tasks[0]!.operation.phase = 'failed'; expect(() => f.bridge.assertSubmissionAllowed('a')).not.toThrow();
  });
  it('keeps clientApi identity and methods stable while native attention changes', async () => {
    const f = fixture(); const api = f.bridge.api; const notify = vi.fn(); api.subscribe(notify);
    await api.snapshot(); f.status.set(states([['a', native(false, true)]]));
    // Native status owns the live awaiting-reply fact; unread and failure come from the durable conversation facts.
    expect(f.bridge.api).toBe(api); expect(last(notify).attention.t1).toMatchObject({ running: false, awaitingReply: true });
  });
});

describe('durable conversation attention', () => {
  async function stream(f: ReturnType<typeof fixture>) {
    f.bridge.start(); await vi.waitFor(() => expect(f.feeds).toHaveLength(1));
  }

  it('marks a settled turn unread only after every owned agent is idle', async () => {
    const f = fixture(); const notify = vi.fn(); f.bridge.api.subscribe(notify); await f.bridge.api.snapshot(); await stream(f);
    f.feeds[0]!.push(hostSnapshot(2, { a: settled(3, 'ok', { running: true }) }));
    await vi.waitFor(() => expect(last(notify).conversationAttention.a?.running).toBe(true));
    expect(last(notify).attention.t1?.unread).toBe(false);
    f.feeds[0]!.push(hostSnapshot(3, { a: settled(3) }));
    await vi.waitFor(() => expect(last(notify).attention.t1?.unread).toBe(true));
  });

  it('acknowledges only the viewed conversation and clears the task once all its conversations are read', async () => {
    const f = fixture(); const notify = vi.fn(); f.bridge.api.subscribe(notify); await f.bridge.api.snapshot(); await stream(f);
    f.feeds[0]!.push(hostSnapshot(2, { a: settled(3), b: settled(4), c: settled(5, 'error') }));
    await vi.waitFor(() => expect(last(notify).attention.t1?.unread).toBe(true));
    expect(last(notify).attention.t2?.failed).toBe(true);
    const stopA = f.bridge.viewSession('a');
    expect(last(notify).conversationAttention.a?.unread).toBe(false);
    expect(last(notify).attention.t1?.unread).toBe(true);
    expect(last(notify).attention.t2?.failed).toBe(true);
    const stopB = f.bridge.viewSession('b');
    expect(last(notify).attention.t1?.unread).toBe(false);
    stopA(); stopB();
  });

  it('acknowledges a turn that settles while its conversation is viewed, without clearing another one', async () => {
    const f = fixture(); const notify = vi.fn(); f.bridge.api.subscribe(notify); await f.bridge.api.snapshot(); await stream(f);
    f.feeds[0]!.push(hostSnapshot(2, { a: settled(3) }));
    await vi.waitFor(() => expect(last(notify).attention.t1?.unread).toBe(true));
    const stop = f.bridge.viewSession('a');
    f.feeds[0]!.push(hostSnapshot(3, { a: settled(7, 'error') }));
    await vi.waitFor(() => expect(last(notify).sequence).toBe(3));
    expect(last(notify).conversationAttention.a?.failed).toBe(false);
    stop();
    f.feeds[0]!.push(hostSnapshot(4, { a: settled(7, 'error') }));
    await vi.waitFor(() => expect(last(notify).sequence).toBe(4));
    expect(last(notify).attention.t1?.failed).toBe(false);
  });

  it('acknowledges the settled turn when a tab closes and lets a later failure mark it again', async () => {
    const f = fixture(); const notify = vi.fn(); f.bridge.api.subscribe(notify); await f.bridge.api.snapshot(); await stream(f);
    f.feeds[0]!.push(closed([], { a: settled(3) }, 2));
    await vi.waitFor(() => expect(last(notify).attention.t1?.unread).toBe(true));
    f.feeds[0]!.push(closed(['a'], { a: settled(3) }, 3));
    await vi.waitFor(() => expect(last(notify).sequence).toBe(3));
    expect(last(notify).attention.t1?.unread).toBe(false);
    f.feeds[0]!.push(closed(['a'], { a: settled(9, 'error') }, 4));
    await vi.waitFor(() => expect(last(notify).sequence).toBe(4));
    expect(last(notify).attention.t1?.failed).toBe(true);
  });

  it('keeps a turn unread when the first snapshot already reports the conversation as closed', async () => {
    const f = fixture();
    vi.mocked(f.remote.kanban.snapshot).mockResolvedValue({ ok: true, value: { ok: true, value: closed(['a'], { a: settled(3) }, 2) } });
    const notify = vi.fn(); f.bridge.api.subscribe(notify);
    await f.bridge.api.snapshot();
    expect(last(notify).attention.t1?.unread).toBe(true);
    expect(last(notify).conversationAttention.a?.unread).toBe(true);
  });

  it('acknowledges only the turn settled before the close', async () => {
    const f = fixture(); const notify = vi.fn(); f.bridge.api.subscribe(notify); await f.bridge.api.snapshot(); await stream(f);
    f.feeds[0]!.push(closed([], { a: settled(3) }, 2));
    await vi.waitFor(() => expect(last(notify).attention.t1?.unread).toBe(true));
    // The close transition observes the facts from the previous snapshot, so the turn
    // that settled in the same snapshot is still unread.
    f.feeds[0]!.push(closed(['a'], { a: settled(9, 'error') }, 3));
    await vi.waitFor(() => expect(last(notify).sequence).toBe(3));
    expect(last(notify).conversationAttention.a?.failed).toBe(true);
    expect(last(notify).attention.t1?.failed).toBe(true);
  });

  it('persists the acknowledgment so a new bridge does not mark the same turn unread', async () => {
    const storage = memoryStorage();
    const first = fixture({ storage });
    const notify = vi.fn(); first.bridge.api.subscribe(notify); await first.bridge.api.snapshot(); await stream(first);
    first.feeds[0]!.push(hostSnapshot(2, { a: settled(3) }));
    await vi.waitFor(() => expect(last(notify).attention.t1?.unread).toBe(true));
    first.bridge.viewSession('a');
    expect(last(notify).attention.t1?.unread).toBe(false);
    await first.bridge.dispose();
    const second = fixture({ storage });
    const accepted = vi.fn(); second.bridge.api.subscribe(accepted); await second.bridge.api.snapshot(); await stream(second);
    second.feeds[0]!.push(hostSnapshot(2, { a: settled(3) }));
    await vi.waitFor(() => expect(last(accepted).sequence).toBe(2));
    expect(last(accepted).attention.t1?.unread).toBe(false);
  });

  it('does not seed a read state: an existing settled turn without an acknowledgment is unread', async () => {
    const f = fixture(); const notify = vi.fn(); f.bridge.api.subscribe(notify); await f.bridge.api.snapshot(); await stream(f);
    f.feeds[0]!.push(hostSnapshot(2, { a: settled(3) }));
    await vi.waitFor(() => expect(last(notify).conversationAttention.a?.unread).toBe(true));
    expect(last(notify).attention.t1?.unread).toBe(true);
  });

  it('acknowledges a whole board without displaying any conversation', async () => {
    const f = fixture(); const notify = vi.fn(); f.bridge.api.subscribe(notify); await f.bridge.api.snapshot(); await stream(f);
    f.feeds[0]!.push(hostSnapshot(2, { a: settled(3), b: settled(4), c: settled(5, 'error') }));
    await vi.waitFor(() => expect(last(notify).attention.t1?.unread).toBe(true));
    expect(last(notify).attention.t2?.failed).toBe(true);
    f.bridge.markAllRead(['a', 'b']);
    expect(last(notify).attention.t1?.unread).toBe(false);
    expect(last(notify).attention.t2?.failed).toBe(true);
    f.bridge.markAllRead(['c']);
    expect(last(notify).attention.t2?.failed).toBe(false);
  });

  it('leaves a live awaiting reply in place when it acknowledges a board', async () => {
    const f = fixture(); const notify = vi.fn(); f.bridge.api.subscribe(notify); await f.bridge.api.snapshot(); await stream(f);
    const pending = { kinds: ['native-question' as const], queuedPrompts: 0 };
    f.feeds[0]!.push(hostSnapshot(2, { a: { running: false, background: [], pending, settledTurn: { seq: 3, outcome: 'ok' } } }));
    await vi.waitFor(() => expect(last(notify).attention.t1?.awaitingReply).toBe(true));
    expect(last(notify).attention.t1?.unread).toBe(true);
    f.bridge.markAllRead(['a', 'b', 'c']);
    expect(last(notify).attention.t1?.unread).toBe(false);
    expect(last(notify).attention.t1?.awaitingReply).toBe(true);
  });

  it('keeps a bulk acknowledgment across a new bridge over the same storage', async () => {
    const storage = memoryStorage();
    const first = fixture({ storage });
    const notify = vi.fn(); first.bridge.api.subscribe(notify); await first.bridge.api.snapshot(); await stream(first);
    first.feeds[0]!.push(hostSnapshot(2, { a: settled(3), b: settled(4) }));
    await vi.waitFor(() => expect(last(notify).attention.t1?.unread).toBe(true));
    first.bridge.markAllRead(['a', 'b']);
    expect(last(notify).attention.t1?.unread).toBe(false);
    await first.bridge.dispose();
    const second = fixture({ storage });
    const accepted = vi.fn(); second.bridge.api.subscribe(accepted); await second.bridge.api.snapshot(); await stream(second);
    second.feeds[0]!.push(hostSnapshot(2, { a: settled(3), b: settled(4) }));
    await vi.waitFor(() => expect(last(accepted).sequence).toBe(2));
    expect(last(accepted).attention.t1?.unread).toBe(false);
  });
});

describe('honest local view acknowledgement', () => {
  it('owns at most one plugin composer per Session and releases the ownership idempotently', () => {
    const f = fixture(); const release = f.bridge.claimComposer('a'); expect(release).toBeTypeOf('function');
    expect(f.bridge.claimComposer('a')).toBeUndefined(); expect(f.bridge.claimComposer('b')).toBeTypeOf('function');
    release?.(); release?.(); expect(f.bridge.claimComposer('a')).toBeTypeOf('function');
  });
});

describe('question feed bridge', () => {
  it('tracks one conversation, opens one feed, and applies baseline and update frames', async () => {
    const f = fixture();
    f.bridge.trackQuestions('a'); f.bridge.trackQuestions('a');
    await vi.waitFor(() => expect(f.questionFeeds).toHaveLength(1));
    expect(f.remote.kanban.questionsFollow).toHaveBeenCalledWith({ sessionId: 'a' }, expect.any(AbortSignal));
    f.questionFeeds[0]!.push({ kind: 'baseline', rounds: [round()] });
    await vi.waitFor(() => expect(f.bridge.questionsView.getSnapshot().rounds).toEqual([round()]));
    f.questionFeeds[0]!.push({ kind: 'update', rounds: [round(true)] });
    await vi.waitFor(() => expect(f.bridge.questionsView.getSnapshot().rounds[0]?.answered).toBe(true));
  });

  it('publishes a feed error and reopens it on retry', async () => {
    const f = fixture();
    f.bridge.trackQuestions('a');
    await vi.waitFor(() => expect(f.questionFeeds).toHaveLength(1));
    f.questionFeeds[0]!.fail(new Error('Question feed unavailable'));
    await vi.waitFor(() => expect(f.bridge.questionsView.getSnapshot().errors.get('a')?.message).toBe('Question feed unavailable'));
    f.bridge.retryQuestions('a');
    await vi.waitFor(() => expect(f.questionFeeds.length).toBeGreaterThanOrEqual(2));
    expect(f.bridge.questionsView.getSnapshot().errors.has('a')).toBe(false);
  });

  it('removes a dismissed round locally and filters a later baseline', async () => {
    const f = fixture(); f.bridge.trackQuestions('a');
    await vi.waitFor(() => expect(f.questionFeeds).toHaveLength(1));
    f.questionFeeds[0]!.push({ kind: 'baseline', rounds: [round()] });
    await vi.waitFor(() => expect(f.bridge.questionsView.getSnapshot().rounds).toHaveLength(1));
    vi.mocked(f.remote.kanban.dismissQuestions).mockResolvedValueOnce({ ok: true, value: { ok: true, value: [] } });
    await f.bridge.dismissQuestions('a', 'round');
    expect(f.remote.kanban.dismissQuestions).toHaveBeenCalledWith({ sessionId: 'a', roundId: 'round' });
    expect(f.bridge.questionsView.getSnapshot().rounds).toEqual([]);
    f.questionFeeds[0]!.push({ kind: 'baseline', rounds: [round()] });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(f.bridge.questionsView.getSnapshot().rounds).toEqual([]);
  });

  it('keeps the round when the host rejects the dismissal', async () => {
    const f = fixture(); f.bridge.trackQuestions('a');
    await vi.waitFor(() => expect(f.questionFeeds).toHaveLength(1));
    f.questionFeeds[0]!.push({ kind: 'baseline', rounds: [round()] });
    await vi.waitFor(() => expect(f.bridge.questionsView.getSnapshot().rounds).toHaveLength(1));
    vi.mocked(f.remote.kanban.dismissQuestions).mockRejectedValueOnce(Object.assign(new Error('No such round'), { code: 'OTHER_FAILURE' }));
    await expect(f.bridge.dismissQuestions('a', 'round')).rejects.toThrow('No such round');
    expect(f.bridge.questionsView.getSnapshot().rounds).toHaveLength(1);
  });

  it('treats an already dismissed round as success and filters a later baseline', async () => {
    const f = fixture(); f.bridge.trackQuestions('a');
    await vi.waitFor(() => expect(f.questionFeeds).toHaveLength(1));
    f.questionFeeds[0]!.push({ kind: 'baseline', rounds: [round()] });
    await vi.waitFor(() => expect(f.bridge.questionsView.getSnapshot().rounds).toHaveLength(1));
    vi.mocked(f.remote.kanban.dismissQuestions).mockResolvedValueOnce({ ok: true, value: { ok: false, error: { code: 'QUESTION_ROUND_NOT_FOUND', message: 'Already dismissed' } } });
    await expect(f.bridge.dismissQuestions('a', 'round')).resolves.toEqual([]);
    f.questionFeeds[0]!.push({ kind: 'baseline', rounds: [round()] });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(f.bridge.questionsView.getSnapshot().rounds).toEqual([]);
  });

  it('does not hide unrelated unresolved rounds when the trigger is missing', async () => {
    const f = fixture(); f.bridge.trackQuestions('a');
    await vi.waitFor(() => expect(f.questionFeeds).toHaveLength(1));
    f.questionFeeds[0]!.push({ kind: 'baseline', rounds: [round(), { ...round(), id: 'round-2' }] });
    await vi.waitFor(() => expect(f.bridge.questionsView.getSnapshot().rounds).toHaveLength(2));
    vi.mocked(f.remote.kanban.dismissQuestions).mockResolvedValueOnce({ ok: true, value: { ok: false, error: { code: 'QUESTION_ROUND_NOT_FOUND', message: 'Already answered' } } });
    await expect(f.bridge.dismissQuestions('a', 'round')).resolves.toMatchObject([{ id: 'round-2' }]);
    expect(f.bridge.questionsView.getSnapshot().rounds.map(value => value.id)).toEqual(['round-2']);
  });
});
