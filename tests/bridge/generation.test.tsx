// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { RemoteStream, type RemoteStreamOptions } from '@deepseek-ai/dsh-api-gateway/client';
import type { RemoteResult, RemoteStreamHandle } from '@deepseek-ai/dsh-typert-protocol';
import type { FullHostSnapshot, HostSnapshot, KanbanSnapshot, Outcome } from '../../src/shared/types.js';
import { ClientBridge, type BridgeRemote } from '../../src/client-bridge.js';
import { BoardView } from '../../src/client/board.js';

class Feed implements RemoteStreamHandle<HostSnapshot, never>, AsyncIterator<HostSnapshot> {
  private values: HostSnapshot[] = []; private done = false;
  private pending: ((value: IteratorResult<HostSnapshot>) => void) | undefined;
  push(value: HostSnapshot) { if (this.pending) { this.pending({ done: false, value }); this.pending = undefined; } else this.values.push(value); }
  send(_value: never): void { throw new Error('No uplink'); }
  end(): void { this.dispose(); }
  dispose(): void { this.done = true; this.pending?.({ done: true, value: undefined }); this.pending = undefined; }
  next(): Promise<IteratorResult<HostSnapshot>> {
    if (this.values.length) return Promise.resolve({ done: false, value: this.values.shift()! });
    if (this.done) return Promise.resolve({ done: true, value: undefined });
    return new Promise(resolve => { this.pending = resolve; });
  }
  return(): Promise<IteratorResult<HostSnapshot>> { this.dispose(); return Promise.resolve({ done: true, value: undefined }); }
  [Symbol.asyncIterator](): AsyncIterator<HostSnapshot> { return this; }
}
function snapshot(sequence: number, title: string): FullHostSnapshot {
  const now = '2026-10-21T00:00:00Z';
  return { sequence, stateRevision: sequence, conversations: {}, sharing: {}, state: { hubs: [{ id: 'hub', name: 'Hub', revision: 0, projects: [], boards: [{ id: 'board', name: 'Board', workflowYaml: '', workflow: { name: 'Workflow', initialColumnId: 'backlog', columns: [{ id: 'backlog', name: 'Backlog' }], groups: [] }, createdAt: now, updatedAt: now }], notes: [], tasks: [{ id: 'task', boardId: 'board', title, description: '', projectId: 'p', columnId: 'backlog', position: 0, sessionIds: [], closedSessionIds: [], effectiveCwd: '/project', worktree: null, operation: null, createdAt: '', updatedAt: '' }], createdAt: now, updatedAt: now }], settings: { revision: 0 } } };
}
const success = (value: HostSnapshot): RemoteResult<Outcome<HostSnapshot>> => ({ ok: true, value: { ok: true, value } });
const bridges: ClientBridge[] = [];
afterEach(async () => { cleanup(); for (const bridge of bridges.splice(0)) await bridge.dispose(); });
function fixture() {
  const feeds: Feed[] = [];
  const remote: BridgeRemote = {
    kanban: {
      snapshot: vi.fn().mockResolvedValue(success(snapshot(7, 'Before restart'))),
      command: vi.fn().mockResolvedValue(success(snapshot(7, 'Before restart'))),
      sharing: vi.fn().mockResolvedValue(success(snapshot(7, 'Before restart'))),
      scriptedReview: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: { stage: { boardId: 'board', stageId: 'wait', stageIdentity: 'wait-key', name: 'Wait' }, version: { fingerprint: 'version', stageGeneration: 'generation', captured: true, directoryDependent: false }, code: 'echo test', language: 'bash', directory: 'task', source: { kind: 'inline' }, exits: { ok: 'done' }, env: [], params: [], approval: 'required', captured: { taskId: 't', entryId: 'entry', executionDirectory: '/project' } } } }),
      scriptedVariables: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: { env: [], variables: [] } } }),
      branches: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: [] } }),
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
      detectProject: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: { kind: 'git', projectPath: '/repo', gitRootPath: '/repo', defaultBranch: 'main' } } }),
      sessionInspect: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: { observation: null } } }),
      sessionRepair: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: { backupPath: '/backups/s', renamed: 1 } } }),
      localDrive: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: { action: 'roots', discovery: { state: 'empty', locations: [] } } } }),
      questionsFollow: vi.fn(() => { throw new Error('Question feed is not used in this test'); }) as unknown as BridgeRemote['kanban']['questionsFollow'],
      dismissQuestions: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: [] } }),
      saveQuestionDraft: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: null } }),
      follow: (signal?: AbortSignal) => { const feed = new Feed(); feeds.push(feed); signal?.addEventListener('abort', () => feed.dispose(), { once: true }); return feed; },
    },
    $stream<Item>(options: RemoteStreamOptions<Item>) { return new RemoteStream({ generation: { getSnapshot: () => ({ id: 1, host: { home: '/home' } }), subscribe: () => () => {} } }, options); },
  };
  const bridge = new ClientBridge(remote, { getSnapshot: () => new Map(), subscribe: () => () => {} }); bridges.push(bridge);
  return { bridge, remote, feeds };
}
describe('combined native bridge + actual BoardView generation ordering', () => {
  it.each(['snapshot', 'command'] as const)('renders a reset baseline and rejects an old in-flight %s with a higher old sequence', async method => {
    const f = fixture(); const accepted: KanbanSnapshot[] = [];
    f.bridge.api.subscribe(value => accepted.push(value));
    render(<BoardView api={f.bridge.api} renderConversation={() => null} />);
    await screen.findByRole('button', { name: 'Open task Before restart' });
    f.bridge.start(); await waitFor(() => expect(f.feeds).toHaveLength(1));
    await act(async () => f.feeds[0]!.push(snapshot(7, 'Before restart')));
    await waitFor(() => expect(accepted.at(-1)?.clientEpoch).toBe(1));
    let resolveOld!: (value: RemoteResult<Outcome<HostSnapshot>>) => void;
    const oldResponse = new Promise<RemoteResult<Outcome<HostSnapshot>>>(resolve => { resolveOld = resolve; });
    vi.mocked(f.remote.kanban[method]).mockReturnValueOnce(oldResponse);
    const inFlight = method === 'snapshot' ? f.bridge.api.snapshot() : f.bridge.api.command({ type: 'task.edit', taskId: 'task', title: 'Changed' });
    f.bridge.retry(); await waitFor(() => expect(f.feeds).toHaveLength(2));
    await act(async () => f.feeds[1]!.push(snapshot(0, 'After restart')));
    await screen.findByRole('button', { name: 'Open task After restart' });
    expect(screen.queryByRole('button', { name: 'Open task Before restart' })).toBeNull();
    expect(accepted.at(-1)).toMatchObject({ sequence: 0, clientEpoch: 2 });
    await act(async () => { resolveOld(success(snapshot(9, 'Late obsolete response'))); await inFlight; });
    expect(screen.getByRole('button', { name: 'Open task After restart' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Open task Late obsolete response' })).toBeNull();
    await expect(inFlight).resolves.toMatchObject({ sequence: 0, clientEpoch: 2 });
    expect(accepted.at(-1)?.state.hubs[0]?.tasks[0]?.title).toBe('After restart');
  });
});
