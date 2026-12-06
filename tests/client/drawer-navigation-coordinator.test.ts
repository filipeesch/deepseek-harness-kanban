import { describe, expect, it, vi } from 'vitest';
import type { KanbanSnapshot, Task } from '../../src/shared/types.js';
import { DrawerNavigationCoordinator, type DrawerNavigationPorts } from '../../src/client/drawer-navigation-coordinator.js';
import { createBoardPageState, noteDrawerOpen, noteSelectionIntent, taskPageState } from '../../src/client/page-state.js';
import type { DrawerSessionList } from '../../src/client/drawer-navigation.js';
import { conversationOf } from '../../src/client/drawer-view.js';
import { deferred } from './helpers.js';

function task(overrides: Partial<Task> = {}): Task {
  return { id: 't1', title: 'Task', description: '', projectId: 'p1', columnId: 'c1', position: 1, sessionIds: ['s1', 's2'], closedSessionIds: [], effectiveCwd: '/repo', worktree: null, operation: null, createdAt: 'now', updatedAt: 'now', ...overrides };
}

function snapshotOf(tasks: readonly Task[]): KanbanSnapshot {
  return { sequence: 1, stateRevision: 1, conversations: {}, sharing: {}, state: { hubs: [{ tasks }] } } as unknown as KanbanSnapshot;
}

/** The Session the host just selected: the only row retained as mainView. */
const main = { retainedBy: { mainView: 1 } };
const child = (parentId: string) => ({ origin: 'subagent' as const, parentId, retainedBy: { mainView: 1 } });

function harness(options: { tasks?: readonly Task[]; rows?: DrawerSessionList['byId']; drawer?: string | null; panel?: string | null; refresh?: () => Promise<void>; attach?: DrawerNavigationPorts['attachFork']; timeoutMs?: number; now?: () => number } = {}) {
  let panel: string | null = options.panel ?? 'kanban';
  const listeners = new Set<() => void>();
  const panelSelections: Array<string | null> = [];
  const panelPort = {
    activePanel: () => panel,
    selectPanel: (id: string) => { panelSelections.push(id); panel = id; for (const listener of [...listeners]) listener(); },
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  const navigate = (next: string | null) => { panelSelections.length = 0; panel = next; for (const listener of [...listeners]) listener(); };
  let rows: DrawerSessionList['byId'] = options.rows ?? {};
  const catalogListeners = new Set<() => void>();
  const list = () => ({ byId: rows });
  const refresh = vi.fn(options.refresh ?? (async () => {}));
  const tasks = options.tasks ?? [task()];
  const pageState = createBoardPageState();
  pageState.selectedTaskId = options.drawer === undefined ? 't1' : options.drawer;
  const attachFork = vi.fn(options.attach ?? (async (taskId: string, _parent: string, sessionId: string) => snapshotOf([task({ id: taskId, sessionIds: ['s1', 's2', sessionId] })])));
  const report = vi.fn();
  const coordinator = new DrawerNavigationCoordinator({
    panelId: 'kanban',
    panel: panelPort,
    sessions: {
      list,
      refresh,
      subagentAddress: sessionId => rows[sessionId]?.origin === 'subagent' && rows[sessionId]?.parentId !== undefined ? { parentSessionId: rows[sessionId]!.parentId!, sessionId, mode: 'continuable' } : undefined,
      subscribe: (listener: () => void) => { catalogListeners.add(listener); return () => { catalogListeners.delete(listener); }; },
    },
    snapshot: () => snapshotOf(tasks),
    pageState,
    attachFork,
    report,
    ...(options.timeoutMs === undefined ? {} : { classificationTimeoutMs: options.timeoutMs }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  coordinator.start();
  return {
    coordinator, pageState, navigate, panelPort, refresh, attachFork, report, panelSelections,
    panel: () => panel,
    setRows: (next: DrawerSessionList['byId']) => { rows = next; for (const listener of [...catalogListeners]) listener(); },
    page: () => taskPageState(pageState, 't1'),
  };
}

describe('drawer navigation coordinator', () => {
  it('selects an owned conversation and restores the Kanban panel in the same update', () => {
    const f = harness({ rows: { s2: main } });
    f.navigate(null);
    expect(f.page().view).toEqual({ kind: 'conversation', sessionId: 's2', selectionRequired: false });
    expect(f.panel()).toBe('kanban');
    expect(f.panelSelections).toEqual(['kanban']);
    expect(f.attachFork).not.toHaveBeenCalled();
    expect(f.coordinator.getSnapshot()).toBeGreaterThan(0);
  });

  it('peeks an owned descendant and does not change the host selection', () => {
    const f = harness({ rows: { s1: {}, child: child('s1') } });
    f.navigate(null);
    expect(f.page().view).toEqual({ kind: 'peek', conversationId: null, selectionRequired: false, target: { parentSessionId: 's1', sessionId: 'child', mode: 'continuable' } });
    expect(f.panelSelections).toEqual(['kanban']);
  });

  it('leaves a foreign target native and changes nothing', () => {
    const f = harness({ rows: { s1: {}, other: {}, child: child('other') } });
    f.navigate(null);
    expect(f.page().view).toEqual({ kind: 'conversation', sessionId: null, selectionRequired: false });
    expect(f.panelSelections).toEqual([]);
    expect(f.panel()).toBeNull();
  });

  it('leaves a closed conversation native', () => {
    const f = harness({ tasks: [task({ sessionIds: ['s1'], closedSessionIds: ['s1'] })], rows: { s1: main } });
    f.navigate(null);
    expect(f.panelSelections).toEqual([]);
    expect(conversationOf(f.page().view)).toBeNull();
  });

  it('fails closed for a cyclic lineage', () => {
    const f = harness({ rows: { a: child('b'), b: child('a') } });
    f.navigate(null);
    expect(f.panelSelections).toEqual([]);
  });

  it('does nothing without an open drawer or when another panel was active', () => {
    const noDrawer = harness({ rows: { s2: main }, drawer: null });
    noDrawer.navigate(null);
    expect(noDrawer.panelSelections).toEqual([]);
    const otherPanel = harness({ rows: { s2: main }, panel: 'settings' });
    otherPanel.navigate(null);
    expect(otherPanel.panelSelections).toEqual([]);
  });

  it('claims a fresh fork after one list refresh and selects the attached conversation', async () => {
    let resolveRefresh: (() => void) | undefined;
    const f = harness({
      rows: { s1: {}, fresh: main },
      refresh: () => new Promise<void>(resolve => { resolveRefresh = resolve; }),
    });
    f.page().view = { kind: 'conversation', sessionId: 's1', selectionRequired: false };
    f.navigate(null);
    // The placeholder has no parent yet, so nothing is claimed before the refresh.
    expect(f.attachFork).not.toHaveBeenCalled();
    expect(f.panelSelections).toEqual([]);
    f.setRows({ s1: {}, fresh: { ...main, parentId: 's1' } });
    resolveRefresh?.();
    await vi.waitFor(() => expect(f.page().view).toEqual({ kind: 'conversation', sessionId: 'fresh', selectionRequired: false }));
    expect(f.attachFork).toHaveBeenCalledWith('t1', 's1', 'fresh');
    expect(f.page().claim).toBeNull();
    expect(f.panelSelections).toEqual(['kanban']);
    expect(f.refresh).toHaveBeenCalledOnce();
  });

  it('shows the failure when the host refuses the claim', async () => {
    const f = harness({
      rows: { s1: {}, fresh: main },
      refresh: async () => {},
      attach: async () => { throw { code: 'TASK_BUSY', message: 'The task is busy; the branch could not be attached yet.' }; },
    });
    f.setRows({ s1: {}, fresh: { ...main, parentId: 's1' } });
    f.navigate(null);
    await vi.waitFor(() => expect(f.page().claim?.error ?? '').toContain('busy'));
    expect(conversationOf(f.page().view)).toBeNull();
    expect(f.panelSelections).toEqual(['kanban']);
    expect(f.report).toHaveBeenCalled();
  });

  it('does not claim a Session it cannot prove against an open conversation', async () => {
    // The drawer presents no conversation, so there is nothing to prove the branch against.
    const f = harness({ rows: { blank: main }, refresh: async () => {} });
    f.navigate(null);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(f.attachFork).not.toHaveBeenCalled();
    expect(f.panelSelections).toEqual([]);
    expect(f.refresh).toHaveBeenCalledOnce();
  });

  it('claims a branch the host proves against the open conversation', async () => {
    const f = harness({ rows: { s1: {}, fresh: main }, refresh: async () => {} });
    f.page().view = { kind: 'conversation', sessionId: 's1', selectionRequired: false };
    f.navigate(null);
    await vi.waitFor(() => expect(f.page().view).toEqual({ kind: 'conversation', sessionId: 'fresh', selectionRequired: false }));
    expect(f.attachFork).toHaveBeenCalledWith('t1', 's1', 'fresh');
    expect(f.panelSelections).toEqual(['kanban']);
    expect(f.page().claim).toBeNull();
  });

  it('keeps the native navigation when the host refuses the branch', async () => {
    const f = harness({
      rows: { s1: {}, fresh: main },
      refresh: async () => {},
      attach: async () => { throw { code: 'FORK_LINEAGE_MISMATCH', message: 'The branch does not inherit this conversation.' }; },
    });
    f.page().view = { kind: 'conversation', sessionId: 's1', selectionRequired: false };
    f.navigate(null);
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(f.panelSelections).toEqual([]);
    expect(f.page().view).toEqual({ kind: 'conversation', sessionId: 's1', selectionRequired: false });
    // The refusal is a normal outcome, not a failure to report: no pending claim, no report.
    expect(f.page().claim).toBeNull();
    expect(f.report).not.toHaveBeenCalled();
  });

  it('leaves an ordinary chat native after the host refuses to prove it as a branch', async () => {
    // An ordinary chat is listed without a parent, so the drawer asks the host once and the
    // host's refusal ends the claim without presenting a failure or re-selecting the panel.
    const f = harness({
      rows: { s1: {}, chat: main },
      refresh: async () => {},
      attach: async () => { throw { code: 'FORK_LINEAGE_MISMATCH', message: 'Only a branch of a conversation of this task can be attached.' }; },
    });
    f.page().view = { kind: 'conversation', sessionId: 's1', selectionRequired: false };
    f.navigate(null);
    await vi.waitFor(() => expect(f.attachFork).toHaveBeenCalledWith('t1', 's1', 'chat'));
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(f.panelSelections).toEqual([]);
    expect(f.page().view).toEqual({ kind: 'conversation', sessionId: 's1', selectionRequired: false });
    expect(f.page().claim).toBeNull();
    expect(f.report).not.toHaveBeenCalled();
  });

  it('drops a classification that the timeout expired', async () => {
    let clock = 0;
    let resolveRefresh: (() => void) | undefined;
    const f = harness({
      rows: { s1: {}, fresh: main },
      refresh: () => new Promise<void>(resolve => { resolveRefresh = resolve; }),
      timeoutMs: 100,
      now: () => clock,
    });
    f.navigate(null);
    clock = 500;
    f.setRows({ s1: {}, fresh: { ...main, parentId: 's1' } });
    resolveRefresh?.();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(f.attachFork).not.toHaveBeenCalled();
    expect(f.panelSelections).toEqual([]);
  });

  it('supersedes a pending classification when the catalog moves the main Session', async () => {
    const pending: Array<() => void> = [];
    const f = harness({
      rows: { s1: {}, fresh: main },
      refresh: () => new Promise<void>(resolve => { pending.push(resolve); }),
    });
    f.navigate(null);
    // The person selects another Session while the fork lineage is still loading.
    f.setRows({ s2: main });
    // The refresh then reveals the fork, but that classification is stale.
    f.setRows({ s1: {}, fresh: { ...main, parentId: 's1' }, s2: main });
    pending[0]?.();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(f.attachFork).not.toHaveBeenCalled();
    expect(f.panelSelections).toEqual([]);
    expect(conversationOf(f.page().view)).toBeNull();
  });

  it('resolves a target the catalog reports only after one refresh', async () => {
    const f = harness({ rows: {} });
    f.navigate(null);
    expect(f.panelSelections).toEqual([]);
    // The host retained the target before the catalog listed its row.
    f.setRows({ s2: main });
    await vi.waitFor(() => expect(f.panelSelections).toEqual(['kanban']));
    expect(f.page().view).toEqual({ kind: 'conversation', sessionId: 's2', selectionRequired: false });
    expect(f.refresh).toHaveBeenCalledOnce();
  });

  it('keeps a pending classification while the catalog reports no selected Session', async () => {
    const pending: Array<() => void> = [];
    const f = harness({
      rows: { s1: {}, fresh: main },
      refresh: () => new Promise<void>(resolve => { pending.push(resolve); }),
    });
    f.page().view = { kind: 'conversation', sessionId: 's1', selectionRequired: false };
    f.navigate(null);
    // A fresh branch is retained before any row describes it, so the catalog briefly
    // reports no mainView. That is not another navigation.
    f.setRows({ s1: {}, fresh: {} });
    f.setRows({ s1: {}, fresh: { ...main, parentId: 's1' } });
    pending[0]?.();
    await vi.waitFor(() => expect(f.attachFork).toHaveBeenCalledOnce());
    expect(f.page().view).toEqual({ kind: 'conversation', sessionId: 'fresh', selectionRequired: false });
  });

  it('keeps the native navigation when the catalog refresh fails', async () => {
    const f = harness({ rows: { fresh: main }, refresh: async () => { throw new Error('offline'); } });
    f.navigate(null);
    await vi.waitFor(() => expect(f.report).toHaveBeenCalled());
    expect(f.panelSelections).toEqual([]);
    expect(f.attachFork).not.toHaveBeenCalled();
  });

  it('leaves the next panel exit to the host when the drawer initiates it', () => {
    const f = harness({ rows: { s2: main } });
    f.coordinator.suppressNextNavigation('s2');
    f.navigate(null);
    expect(f.panelSelections).toEqual([]);
    expect(conversationOf(f.page().view)).toBeNull();
    // The suppression covers one navigation only.
    f.navigate('kanban');
    f.navigate(null);
    expect(f.panelSelections).toEqual(['kanban']);
  });

  it('reports a proven branch the host could not attach', async () => {
    const f = harness({
      rows: { s1: {}, fresh: main },
      refresh: async () => {},
      attach: async () => { throw { code: 'TASK_BUSY', message: 'The task stayed busy while the branch was attached. Try again.' }; },
    });
    f.page().view = { kind: 'conversation', sessionId: 's1', selectionRequired: false };
    f.navigate(null);
    await vi.waitFor(() => expect(f.page().claim?.error ?? '').toContain('busy'));
    expect(f.page().claim?.sessionId).toBe('fresh');
    expect(f.panelSelections).toEqual(['kanban']);
  });

  it('does not claim a branch taken while peeking a descendant', async () => {
    const f = harness({ rows: { s1: {}, child: { origin: 'subagent', parentId: 's1' }, fresh: main }, refresh: async () => {} });
    f.page().view = { kind: 'peek', conversationId: 's1', selectionRequired: false, target: { parentSessionId: 's1', sessionId: 'child', mode: 'continuable' } };
    f.navigate(null);
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(f.attachFork).not.toHaveBeenCalled();
    expect(f.panelSelections).toEqual([]);
  });

  it('keeps a tab the person picked while the host attached the branch', async () => {
    let resolveAttach: ((snapshot: KanbanSnapshot) => void) | undefined;
    const f = harness({
      rows: { s1: {}, fresh: main },
      refresh: async () => {},
      attach: () => new Promise(resolve => { resolveAttach = resolve; }),
    });
    f.page().view = { kind: 'conversation', sessionId: 's1', selectionRequired: false };
    f.navigate(null);
    await vi.waitFor(() => expect(f.attachFork).toHaveBeenCalled());
    f.page().view = { kind: 'conversation', sessionId: 's2', selectionRequired: false };
    resolveAttach?.(snapshotOf([task({ id: 't1', sessionIds: ['s1', 's2', 'fresh'] })]));
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(f.page().view).toEqual({ kind: 'conversation', sessionId: 's2', selectionRequired: false });
    expect(f.page().claim).toBeNull();
  });

  it('keeps a newer tab selection when a delayed classification completes', async () => {
    const pending: Array<() => void> = [];
    const f = harness({
      tasks: [task({ sessionIds: ['s1', 's2', 's3'] })],
      rows: {},
      refresh: () => new Promise<void>(resolve => { pending.push(resolve); }),
    });
    f.navigate(null);
    // The catalog is still refreshing when the person selects another conversation.
    f.page().view = { kind: 'conversation', sessionId: 's2', selectionRequired: false };
    noteSelectionIntent(f.page());
    f.setRows({ s3: main });
    pending[0]?.();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(f.page().view).toEqual({ kind: 'conversation', sessionId: 's2', selectionRequired: false });
    expect(f.panelSelections).toEqual([]);
  });

  it('keeps a newer tab selection when a delayed fork classification completes', async () => {
    const pending: Array<() => void> = [];
    const f = harness({ rows: { s1: {}, fresh: main }, refresh: () => new Promise<void>(resolve => { pending.push(resolve); }) });
    f.page().view = { kind: 'conversation', sessionId: 's1', selectionRequired: false };
    f.navigate(null);
    // The person moves on before the catalog reveals the branch lineage.
    f.page().view = { kind: 'conversation', sessionId: 's2', selectionRequired: false };
    noteSelectionIntent(f.page());
    f.setRows({ s1: {}, fresh: { ...main, parentId: 's1' } });
    pending[0]?.();
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(f.page().view).toEqual({ kind: 'conversation', sessionId: 's2', selectionRequired: false });
    expect(f.page().claim).toBeNull();
    expect(f.panelSelections).toEqual([]);
    expect(f.attachFork).not.toHaveBeenCalled();
  });

  it('does not retarget a drawer opened after the branch action began', async () => {
    let resolveAttach: ((snapshot: KanbanSnapshot) => void) | undefined;
    const f = harness({
      rows: { s1: {}, fresh: main },
      refresh: async () => {},
      attach: () => new Promise(resolve => { resolveAttach = resolve; }),
    });
    f.page().view = { kind: 'conversation', sessionId: 's1', selectionRequired: false };
    f.navigate(null);
    await vi.waitFor(() => expect(f.attachFork).toHaveBeenCalled());
    // The drawer closes and reopens on the same conversation while the host works: that
    // is a new drawer lifetime, so the older attach no longer decides its tab.
    noteDrawerOpen(f.page());
    resolveAttach?.(snapshotOf([task({ id: 't1', sessionIds: ['s1', 's2', 'fresh'] })]));
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(f.page().view).toEqual({ kind: 'conversation', sessionId: 's1', selectionRequired: false });
    expect(f.page().claim).toBeNull();
    expect(f.panelSelections).toEqual([]);
  });

  it('exposes a change count to subscribed surfaces', () => {
    const f = harness({ rows: { s2: main } });
    const listener = vi.fn();
    const dispose = f.coordinator.subscribe(listener);
    f.navigate(null);
    expect(listener).toHaveBeenCalled();
    const version = f.coordinator.getSnapshot();
    dispose();
    f.navigate(null);
    expect(f.coordinator.getSnapshot()).toBeGreaterThan(version);
  });
});

describe('overlapping fork claims', () => {
  const attachOf = (first: { promise: Promise<KanbanSnapshot> }, second: { promise: Promise<KanbanSnapshot> }) =>
    (_taskId: string, _parent: string, sessionId: string): Promise<KanbanSnapshot> => sessionId === 'a' ? first.promise : second.promise;

  function requestTwoForks(f: ReturnType<typeof harness>) {
    f.page().view = { kind: 'conversation', sessionId: 's1', selectionRequired: false };
    f.navigate(null);
    f.setRows({ s1: {}, a: {}, b: { ...main, parentId: 's1' } });
    f.navigate(null);
  }

  it('lets the later fork take the selection when it completes first', async () => {
    const first = deferred<KanbanSnapshot>();
    const second = deferred<KanbanSnapshot>();
    const f = harness({ rows: { s1: {}, a: { ...main, parentId: 's1' } }, refresh: async () => {}, attach: attachOf(first, second) });
    requestTwoForks(f);
    await vi.waitFor(() => expect(f.attachFork).toHaveBeenCalledTimes(2));
    expect(f.attachFork.mock.calls.map(call => call[2])).toEqual(['a', 'b']);
    expect(f.page().claim).toEqual({ sessionId: 'b' });

    // The older request completes first: the newer navigation keeps the claim.
    first.resolve(snapshotOf([task({ id: 't1', sessionIds: ['s1', 'a'] })]));
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(conversationOf(f.page().view)).toBe('s1');
    expect(f.page().claim).toEqual({ sessionId: 'b' });

    second.resolve(snapshotOf([task({ id: 't1', sessionIds: ['s1', 'a', 'b'] })]));
    await vi.waitFor(() => expect(conversationOf(f.page().view)).toBe('b'));
    expect(f.page().claim).toBeNull();
  });

  it('keeps the later fork selected when the older one completes last', async () => {
    const first = deferred<KanbanSnapshot>();
    const second = deferred<KanbanSnapshot>();
    const f = harness({ rows: { s1: {}, a: { ...main, parentId: 's1' } }, refresh: async () => {}, attach: attachOf(first, second) });
    requestTwoForks(f);
    await vi.waitFor(() => expect(f.attachFork).toHaveBeenCalledTimes(2));

    second.resolve(snapshotOf([task({ id: 't1', sessionIds: ['s1', 'a', 'b'] })]));
    await vi.waitFor(() => expect(conversationOf(f.page().view)).toBe('b'));
    expect(f.page().claim).toBeNull();

    first.resolve(snapshotOf([task({ id: 't1', sessionIds: ['s1', 'a'] })]));
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(conversationOf(f.page().view)).toBe('b');
    expect(f.page().claim).toBeNull();
  });

  it('keeps the newer claim error when the older request fails afterwards', async () => {
    const first = deferred<KanbanSnapshot>();
    const second = deferred<KanbanSnapshot>();
    const f = harness({ rows: { s1: {}, a: { ...main, parentId: 's1' } }, refresh: async () => {}, attach: attachOf(first, second) });
    requestTwoForks(f);
    await vi.waitFor(() => expect(f.attachFork).toHaveBeenCalledTimes(2));

    second.reject({ code: 'TASK_BUSY', message: 'The later branch could not be attached yet.' });
    await vi.waitFor(() => expect(f.page().claim?.error ?? '').toContain('later branch'));
    expect(f.page().claim?.sessionId).toBe('b');

    first.reject({ code: 'TASK_BUSY', message: 'The older branch could not be attached yet.' });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(f.page().claim?.sessionId).toBe('b');
    expect(f.page().claim?.error ?? '').toContain('later branch');
    expect(f.page().claim?.error ?? '').not.toContain('older branch');
  });
});

describe('host panel departure during a fork', () => {
  const cases = (['recognized', 'unproven'] as const).flatMap(kind =>
    (['success', 'failure'] as const).flatMap(outcome =>
      (['plugins', 'same main chat'] as const).map(destination => ({ kind, outcome, destination }))));

  it.each(cases)('keeps the $kind fork $outcome from changing the drawer after moving to $destination', async ({ kind, outcome, destination }) => {
    const attach = deferred<KanbanSnapshot>();
    const rows = { a: kind === 'recognized' ? { ...main, parentId: 's1' } : main };
    const f = harness({ rows, attach: () => attach.promise });
    f.page().view = { kind: 'conversation', sessionId: 's1', selectionRequired: false };
    f.navigate(null);
    await vi.waitFor(() => expect(f.attachFork).toHaveBeenCalledWith('t1', 's1', 'a'));
    expect(f.panel()).toBe(kind === 'recognized' ? 'kanban' : null);
    expect(f.page().claim).toEqual(kind === 'recognized' ? { sessionId: 'a' } : null);

    f.navigate('plugins');
    if (destination === 'same main chat') f.navigate(null);
    expect(f.pageState.selectedTaskId).toBe('t1');
    if (outcome === 'success') attach.resolve(snapshotOf([task({ sessionIds: ['s1', 's2', 'a'] })]));
    else attach.reject({ code: 'TASK_BUSY', message: 'A late attachment failure.' });
    await attach.promise.catch(() => undefined);

    expect(f.panel()).toBe(destination === 'plugins' ? 'plugins' : null);
    expect(f.panelSelections).toEqual([]);
    expect(conversationOf(f.page().view)).toBe('s1');
    expect(f.page().claim).toBeNull();
    expect(f.attachFork).toHaveBeenCalledOnce();
  });
});

describe('repeat and departed claims', () => {
  it('shares one attachment for a repeated fork and keeps the newer claim pending', async () => {
    const attach = deferred<KanbanSnapshot>();
    const f = harness({ rows: { s1: {}, a: { ...main, parentId: 's1' } }, refresh: async () => {}, attach: () => attach.promise });
    f.page().view = { kind: 'conversation', sessionId: 's1', selectionRequired: false };
    f.navigate(null);
    // The person navigates to the same fork again while the first attachment is pending.
    f.navigate(null);
    await vi.waitFor(() => expect(f.attachFork).toHaveBeenCalledTimes(1));
    expect(f.page().claim).toEqual({ sessionId: 'a' });

    attach.resolve(snapshotOf([task({ id: 't1', sessionIds: ['s1', 'a'] })]));
    await vi.waitFor(() => expect(conversationOf(f.page().view)).toBe('a'));
    expect(f.page().claim).toBeNull();
    // The admitted operation is shared, not attached twice.
    expect(f.attachFork).toHaveBeenCalledTimes(1);
  });

  it('reports one failure for a repeated fork without re-creating an older notice', async () => {
    const attach = deferred<KanbanSnapshot>();
    const f = harness({ rows: { s1: {}, a: { ...main, parentId: 's1' } }, refresh: async () => {}, attach: () => attach.promise });
    f.page().view = { kind: 'conversation', sessionId: 's1', selectionRequired: false };
    f.navigate(null);
    f.navigate(null);
    await vi.waitFor(() => expect(f.attachFork).toHaveBeenCalledTimes(1));

    attach.reject({ code: 'TASK_BUSY', message: 'The branch could not be attached yet.' });
    await vi.waitFor(() => expect(f.page().claim?.error ?? '').toContain('could not be attached'));
    expect(f.page().claim?.sessionId).toBe('a');
    expect(conversationOf(f.page().view)).toBe('s1');
  });

  it('does not retarget a task whose drawer was replaced by another task', async () => {
    const attach = deferred<KanbanSnapshot>();
    const f = harness({
      tasks: [task(), task({ id: 't2', title: 'Second task' })],
      rows: { s1: {}, a: main },
      refresh: async () => {},
      attach: () => attach.promise,
    });
    f.page().view = { kind: 'conversation', sessionId: 's1', selectionRequired: false };
    f.navigate(null);
    await vi.waitFor(() => expect(f.attachFork).toHaveBeenCalled());
    // The person opens another task's drawer; the proof that was already admitted finishes.
    f.pageState.selectedTaskId = 't2';

    attach.resolve(snapshotOf([task({ id: 't1', sessionIds: ['s1', 'a'] }), task({ id: 't2', title: 'Second task' })]));
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(conversationOf(f.page().view)).toBe('s1');
    expect(f.panelSelections).toEqual([]);
    expect(f.attachFork).toHaveBeenCalledOnce();
  });

  it('does not present a departed proof failure or move the panel', async () => {
    const attach = deferred<KanbanSnapshot>();
    const f = harness({
      tasks: [task(), task({ id: 't2', title: 'Second task' })],
      rows: { s1: {}, a: main },
      refresh: async () => {},
      attach: () => attach.promise,
    });
    f.page().view = { kind: 'conversation', sessionId: 's1', selectionRequired: false };
    f.navigate(null);
    await vi.waitFor(() => expect(f.attachFork).toHaveBeenCalled());
    f.pageState.selectedTaskId = 't2';

    attach.reject({ code: 'TASK_BUSY', message: 'The branch could not be attached yet.' });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(f.page().claim).toBeNull();
    expect(conversationOf(f.page().view)).toBe('s1');
    expect(f.panelSelections).toEqual([]);
  });

  it.each(['success', 'failure'] as const)('retires the departed claim on %s while another task has a pending claim', async outcome => {
    const first = deferred<KanbanSnapshot>();
    const second = deferred<KanbanSnapshot>();
    const a = task();
    const b = task({ id: 't2', sessionIds: ['s3'] });
    const f = harness({ tasks: [a, b], rows: { a: { ...main, parentId: 's1' } }, attach: (id) => id === a.id ? first.promise : second.promise });
    f.page().view = { kind: 'conversation', sessionId: 's1', selectionRequired: false };
    f.navigate(null);
    expect(f.page().claim).toEqual({ sessionId: 'a' });

    f.pageState.selectedTaskId = b.id;
    const currentPage = taskPageState(f.pageState, b.id);
    currentPage.view = { kind: 'conversation', sessionId: 's3', selectionRequired: false };
    f.setRows({ b: { ...main, parentId: 's3' } });
    f.navigate(null);
    expect(f.attachFork).toHaveBeenCalledTimes(2);
    expect(currentPage.claim).toEqual({ sessionId: 'b' });
    f.panelSelections.length = 0;

    if (outcome === 'success') first.resolve(snapshotOf([{ ...a, sessionIds: [...a.sessionIds, 'a'] }, b]));
    else first.reject(new Error('The departed attachment failed.'));
    await vi.waitFor(() => expect(f.page().claim).toBeNull());
    expect(conversationOf(f.page().view)).toBe('s1');
    expect(currentPage.claim).toEqual({ sessionId: 'b' });
    expect(conversationOf(currentPage.view)).toBe('s3');
    expect(f.panelSelections).toEqual([]);

    second.resolve(snapshotOf([a, { ...b, sessionIds: ['s3', 'b'] }]));
    await vi.waitFor(() => expect(conversationOf(currentPage.view)).toBe('b'));
    expect(currentPage.claim).toBeNull();
  });

  it('settles an admitted fork without presenting it after the drawer departs', async () => {
    const attach = deferred<KanbanSnapshot>();
    const f = harness({
      tasks: [task(), task({ id: 't2', title: 'Second task' })],
      rows: { s1: {}, a: { ...main, parentId: 's1' } },
      refresh: async () => {},
      attach: () => attach.promise,
    });
    f.page().view = { kind: 'conversation', sessionId: 's1', selectionRequired: false };
    f.navigate(null);
    await vi.waitFor(() => expect(f.attachFork).toHaveBeenCalled());
    expect(f.page().claim).toEqual({ sessionId: 'a' });
    // The admission restored the panel already; only a restoration after departure counts.
    f.panelSelections.length = 0;
    f.pageState.selectedTaskId = 't2';

    attach.resolve(snapshotOf([task({ id: 't1', sessionIds: ['s1', 'a'] }), task({ id: 't2', title: 'Second task' })]));
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(conversationOf(f.page().view)).toBe('s1');
    // The admitted request retires its own pending claim; it presents nothing.
    expect(f.page().claim).toBeNull();
    expect(f.panelSelections).toEqual([]);
    expect(f.attachFork).toHaveBeenCalledOnce();
  });
});
