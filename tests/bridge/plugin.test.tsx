// @vitest-environment jsdom
import React, { useEffect, type ComponentType, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Context } from '@deepseek-ai/cordis';
import { RemoteStream, type RemoteStreamOptions } from '@deepseek-ai/dsh-api-gateway/client';
import { openFilterPopoverByClick } from '../client/helpers.js';
import type { RemoteStreamHandle } from '@deepseek-ai/dsh-typert-protocol';
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client';
import type { StoredEntry } from '@deepseek-ai/dsh-client-ui-slots';
import type { FullHostSnapshot, HostSnapshot, QuestionFeedFrame, QuestionRound, StoredQuestionDraft } from '../../src/shared/types.js';
import { answeredRoundIdOf, questionAnswerNonce, questionAnswerRequestId } from '../../src/shared/question-answer-request.js';
import { apply, inject } from '../../src/client.js';
import { TYPERT_REMOTE } from '../../src/remote.js';
const disposers: Array<() => Promise<void>> = [];
afterEach(async () => { cleanup(); for (const dispose of disposers.splice(0)) await dispose(); });
beforeEach(() => { try { globalThis.localStorage?.clear(); } catch { /* jsdom storage optional */ } });
const question: QuestionRound = { id: 'r', sessionId: 'a', turnId: 't', complete: true, answered: false, pages: [{ callId: 'call-a', sequence: 1, page: { question: 'Choose the implementation', type: 'freetext' }, questionId: 'question:call-a', contentRevision: 0 }] };
class QuestionFeed implements RemoteStreamHandle<QuestionFeedFrame, never>, AsyncIterator<QuestionFeedFrame> {
  private values: QuestionFeedFrame[] = [];
  private done = false;
  private error: unknown;
  private waiter: { resolve: (value: IteratorResult<QuestionFeedFrame>) => void; reject: (reason: unknown) => void } | undefined;
  push(value: QuestionFeedFrame) { if (this.waiter) { this.waiter.resolve({ done: false, value }); this.waiter = undefined; } else this.values.push(value); }
  fail(error: unknown) { this.error = error; this.waiter?.reject(error); this.waiter = undefined; }
  send(_value: never): void { throw new Error('No uplink supported'); }
  end(): void { this.dispose(); }
  dispose(): void { this.done = true; this.waiter?.resolve({ done: true, value: undefined }); this.waiter = undefined; }
  next(): Promise<IteratorResult<QuestionFeedFrame>> {
    if (this.values.length) return Promise.resolve({ done: false, value: this.values.shift()! });
    if (this.error) return Promise.reject(this.error);
    if (this.done) return Promise.resolve({ done: true, value: undefined });
    return new Promise((resolve, reject) => { this.waiter = { resolve, reject }; });
  }
  return(): Promise<IteratorResult<QuestionFeedFrame>> { this.dispose(); return Promise.resolve({ done: true, value: undefined }); }
  [Symbol.asyncIterator](): AsyncIterator<QuestionFeedFrame> { return this; }
}
function snapshot(): FullHostSnapshot {
  const now = '2026-10-21T00:00:00Z';
  return { sequence: 1, stateRevision: 1, conversations: {}, sharing: {}, state: { hubs: [{ id: 'hub', name: 'Hub', revision: 1, projects: [{ id: 'p', name: 'Project', projectKey: 'p', projectPath: '/project', gitRootPath: '/project' }], boards: [{ id: 'board', name: 'Board', workflowYaml: '', workflow: { name: 'Default', initialColumnId: 'backlog', columns: [{ id: 'backlog', name: 'Backlog' }, { id: 'review', name: 'Review', onEnterPrompt: 'Review **carefully**.' }], groups: [] }, createdAt: now, updatedAt: now }], tasks: [{ id: 'task', boardId: 'board', projectId: 'p', title: 'Native task', description: '', columnId: 'backlog', position: 0, sessionIds: ['a', 'b'], closedSessionIds: [], effectiveCwd: '/project', worktree: null, operation: null, createdAt: '', updatedAt: '' }], notes: [], createdAt: now, updatedAt: now }], settings: { revision: 0 } } };
}
/** A two-Hub snapshot with a second board in the first Hub, for navigation coverage. */
function twoHubSnapshot(): FullHostSnapshot {
  const value = snapshot();
  const hubA = value.state.hubs[0]!;
  hubA.name = 'Hub A';
  hubA.boards.push({ ...structuredClone(hubA.boards[0]!), id: 'board-a2', name: 'Board 2' });
  const hubB = structuredClone(hubA);
  hubB.id = 'hub-b'; hubB.name = 'Hub B'; hubB.tasks = [];
  hubB.boards = [{ ...structuredClone(hubA.boards[0]!), id: 'board-b', name: 'Board B' }];
  value.state.hubs.push(hubB);
  return value;
}
type Entry = { options: Record<string, unknown>; Component: ComponentType<Record<string, unknown>> };
function fixture(deferMount = false, rounds: QuestionRound[] = [question], drafts?: Record<string, StoredQuestionDraft>) {
  let mounted = false; let openMount!: () => void;
  const mounting = deferMount ? new Promise<void>(resolve => { openMount = resolve; }) : Promise.resolve();
  const unmount = vi.fn().mockResolvedValue(undefined);
  const mount = vi.fn(async () => { await mounting; mounted = true; return unmount; });
  const entries = new Map<string, Entry>();
  const nativeActions: StoredEntry[] = [];
  const nativeSlots = new Map<string, StoredEntry[]>();
  const taskContextRegistrations: unknown[] = [];
  const taskContextDisposer = vi.fn();
  const focusComposer = vi.fn();
  // An answer is the session prompt now, so the binding carries one; the scoped
  // conversation still owns the composer focus the dock needs.
  const prompt = vi.fn().mockResolvedValue({ ok: true });
  const binding = vi.fn((sessionId: string) => ({ sessionId, session: { prompt }, eventSource, ctx: {} }));
  const scope = vi.fn(() => ({ get: vi.fn(() => ({ input: { for: vi.fn(() => ({ focus: focusComposer })) } })) }));
  const references: SessionReference[] = [];
  const contextWindow = {
    entries: [{ type: 'event', event: { type: 'user/message', data: { source: { kind: 'kanban-task' }, content: [{ type: 'text', text: 'Task: Native task (task-1)' }] } } }],
    hasMore: false, revision: 1, change: { kind: 'replace', entries: [] },
  };
  const eventSource = { getSnapshot: () => contextWindow, subscribe: () => () => {} };
  const sessionState = {
    ids: ['a', 'b'], phase: 'ready', projectionsBySession: {},
    byId: {
      a: { id: 'a', displayTitle: 'Agent 1', running: false, blank: false, retainedBy: {}, updatedAt: 0 },
      b: { id: 'b', displayTitle: 'Agent 2', running: false, blank: false, retainedBy: {}, updatedAt: 0 },
    },
  };
  const list = { getSnapshot: () => sessionState, subscribe: () => () => {} };
  const subagentAddress = vi.fn((sessionId: string) => sessionId === 'child'
    ? { parentSessionId: 'a', childSessionId: 'child', mode: 'continuable' }
    : undefined);
  const retain = vi.fn((target: string | { childSessionId: string }, options: { source: string; signal: AbortSignal }) => {
    const sessionId = typeof target === 'string' ? target : target.childSessionId;
    const reference = { sessionId, binding: { ctx: {}, eventSource }, ready: Promise.resolve({}), release: vi.fn(), [Symbol.dispose]() {} } as unknown as SessionReference;
    references.push(reference); expect(options.source).toBe('kanbanTaskDrawer'); return reference;
  });
  const requestDraftInitialization = vi.fn().mockReturnValue('applied');
  const focus = vi.fn();
  const removeAttachment = vi.fn();
  const conversation = {
    input: {
      requestDraftInitialization,
      for: vi.fn(() => ({ focus, removeAttachment, state: { getSnapshot: () => ({ phase: 'plain', attachmentIds: [] }) } })),
    },
  };
  const refresh = vi.fn().mockResolvedValue(undefined);
  const nativeSelect = vi.fn();
  const agentPresets = {
    list: vi.fn(async () => ({ ok: true, value: { presets: [{ id: 'standard', name: 'Standard', isDefault: true }, { id: 'ptc', name: 'PTC' }] } })),
    select: vi.fn(async () => ({ ok: true, value: {} })),
  };
  const questionFeeds: QuestionFeed[] = [];
  const remote = {
    snapshot: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: snapshot() } }),
    command: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: snapshot() } }),
    branches: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: ['main'] } }),
    detectProject: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: { kind: 'git', projectPath: '/repo', gitRootPath: '/repo', defaultBranch: 'main' } } }),
    questionsFollow: vi.fn((_request: { sessionId: string }, signal?: AbortSignal): RemoteStreamHandle<QuestionFeedFrame, never> => {
      const feed = new QuestionFeed();
      questionFeeds.push(feed);
      if (rounds.length > 0) feed.push({ kind: 'baseline', rounds, ...(drafts === undefined ? {} : { drafts }) });
      signal?.addEventListener('abort', () => feed.dispose(), { once: true });
      return feed;
    }),
    dismissQuestions: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: [] } }),
    saveQuestionDraft: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, value: null } }),
    // The host decides and sends the answer; this fake keeps the native prompt the
    // integration assertions read, including its answered-round identity.
    admitQuestionAnswer: vi.fn(async (request: { sessionId: string; roundId: string; content: Array<{ type: string; text?: string; receiptId?: string }> }) => {
      const content = request.content.map(part => part.type === 'file'
        ? { type: 'file' as const, receiptId: part.receiptId as never }
        : { type: 'text' as const, text: part.text ?? '' });
      await prompt(content, 'queue', undefined, questionAnswerRequestId(request.roundId, questionAnswerNonce()));
      return { ok: true, value: { ok: true, value: [] } };
    }),
    agentPresets,
    follow(signal?: AbortSignal): RemoteStreamHandle<HostSnapshot, never> {
      return {
        async *[Symbol.asyncIterator]() { if (!signal?.aborted) await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true })); },
        send(_value: never) {}, end() {}, dispose() {},
      };
    },
  };
  const uiConversation = {
    events: {
      register: vi.fn((definition: unknown) => { taskContextRegistrations.push(definition); return taskContextDisposer; }),
    },
  };
  const ctx = {
    remote: {
      $mount: mount,
      agentPresets,
      get kanban() { throw new Error(mounted ? 'Namespace used without injection' : 'Namespace used before mount'); },
      $stream<Item>(options: RemoteStreamOptions<Item>) { return new RemoteStream({ generation: { getSnapshot: () => ({ id: 1, host: { home: '/home' } }), subscribe: () => () => {} } }, options); },
    },
    inject(dependencies: string[], initialize: (scoped: Context) => () => Promise<void>) {
      expect(mounted).toBe(true);
      expect(dependencies).toEqual(dependencies[0] === 'remote.agentPresets' ? ['remote.agentPresets'] : ['remote.kanban']);
      const scoped = Object.create(ctx) as Context;
      Object.defineProperty(scoped, 'remote', { value: Object.create(ctx.remote, { kanban: { get: () => remote } }) });
      const cleanup = initialize(scoped); let active = true;
      return Object.assign(Promise.resolve(), { dispose: async () => { if (active) { active = false; await cleanup(); } } });
    },
    slots: {
      inject(_name: string, register: () => void) { register(); return () => {}; },
      register(options: Record<string, unknown>, Component: ComponentType<Record<string, unknown>>) { entries.set(String(options.name) + ':' + String(options.key ?? options.id ?? ''), { options, Component }); return () => {}; },
      entriesOfSlot: vi.fn((key: string) => nativeSlots.get(key) ?? (key === 'conversation.session.header.actions' ? nativeActions : [])),
      subscribe: vi.fn(() => () => {}),
    },
    sessions: { refresh, retain, scope, list, subagentAddress, binding },
    conversation,
    uiConversation,
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    layout: { selectPanel: nativeSelect },
    locale: { bind: vi.fn((namespace: string) => (key: string) => namespace + ':' + key), getSnapshot: () => ({ active: 'en', locales: [], revision: 0 }), subscribe: () => () => {} },
    get mainView() { throw new Error('Global main session access is forbidden'); },
    get userQuestions() { throw new Error('Native question lifecycle access is forbidden'); },
  } as unknown as Context;
  return { ctx, entries, nativeActions, nativeSlots, mount, unmount, openMount: () => openMount(), remote, questionFeeds, prompt, binding, scope, retain, refresh, references, nativeSelect, requestDraftInitialization, focus, focusComposer, agentPresets, uiConversation, sessionState, list, subagentAddress, taskContextRegistrations, taskContextDisposer };
}
async function installed(rounds?: QuestionRound[], drafts?: Record<string, StoredQuestionDraft>) {
  const f = fixture(false, rounds, drafts); const dispose = await apply(f.ctx); disposers.push(dispose); return f;
}

describe('public SDK plugin binding contracts', () => {
  it('registers and disposes every plugin Chat Definition with the client conversation service', async () => {
    const f = fixture(); const dispose = await apply(f.ctx);
    expect(f.uiConversation.events.register).toHaveBeenCalledTimes(5);
    expect(f.taskContextRegistrations[0]).toMatchObject({ kind: 'kanban-task-context', target: 'chat' });
    expect(f.taskContextRegistrations[1]).toMatchObject({ kind: 'kanban-stage-context', target: 'chat' });
    expect(f.taskContextRegistrations[2]).toMatchObject({ kind: 'kanban-stage-notice', target: 'chat' });
    expect(f.taskContextRegistrations[3]).toMatchObject({ kind: 'kanban-scripted-handoff', target: 'chat' });
    expect(f.taskContextRegistrations[4]).toMatchObject({ kind: 'kanban-task-message', target: 'chat' });
    const handoff = f.taskContextRegistrations[3] as typeof import('../../src/client/scripted-handoff-node.js').scriptedHandoffDefinition;
    const event = { type: 'user/message', seq: 9, time: 1, surfaceOp: 'append', data: { id: 'handoff-message', source: { kind: 'scripted-handoff', form: 'notice', summary: 'CI → Manual review', requestId: 'delivery', entryId: 'entry' }, content: [{ type: 'text', text: 'Exit passed · Execution run · [REDACTED]' }] } } as never;
    expect(handoff.match(event)).toEqual({ id: 'handoff-message', role: 'start', exclusive: true });
    expect(handoff.match({ type: 'user/message', data: { id: 'ordinary-message', source: { kind: 'user' } } } as never)).toBeNull();
    for (const definition of [f.taskContextRegistrations[0], f.taskContextRegistrations[1], f.taskContextRegistrations[2], f.taskContextRegistrations[4]] as typeof handoff[]) expect(definition.match(event)).toBeNull();
    const state = handoff.start({} as never, { event } as never, {} as never);
    expect(state).toMatchObject({ form: 'notice', producer: { role: 'inject', label: 'scripted-handoff' }, source: { requestId: 'delivery', entryId: 'entry' } });
    const Handoff = f.entries.get('conversation.chat.node:kanban-scripted-handoff')!.Component;
    render(<Handoff node={{ data: state }} t={(key: string) => key} />);
    const row = screen.getByText('CI → Manual review').closest('details');
    expect(row?.className).toContain('kb-handoff-context-fallback');
    expect(row?.textContent).toContain('Exit passed · Execution run · [REDACTED]');
    expect(f.prompt).not.toHaveBeenCalled();
    expect(f.requestDraftInitialization).not.toHaveBeenCalled();
    await dispose();
    expect(f.taskContextDisposer).toHaveBeenCalledTimes(5);
  });

  it('renders the conversation window seat inside the retained provider', async () => {
    const f = await installed(); const Main = f.entries.get('main:kanban')!.Component;
    const provider = ({ children }: { children: ReactNode }) => <div data-testid="frame-provider">{children}</div>;
    const renderSlot = vi.fn((name: string) => <div data-testid={'slot-' + name} />);
    render(<Main usePanelInfo={(select: (info: { activePanelId: string }) => unknown) => select({ activePanelId: 'kanban' })} SessionProvider={provider} renderSlot={renderSlot} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open task Native task' }));
    const providerNode = await screen.findByTestId('frame-provider');
    expect(within(providerNode).getByTestId('slot-kanban.conversation')).toBeTruthy();
    expect(within(providerNode).queryByTestId('slot-kanban.session.header')).toBeNull();
    expect(renderSlot).toHaveBeenCalledWith('kanban.conversation', {});
  });

  it('awaits the strict namespace mount, then registers additive native slots without startup navigation', async () => {
    const f = fixture(true); const pending = apply(f.ctx);
    expect(f.mount).toHaveBeenCalledWith(TYPERT_REMOTE); expect(f.entries.size).toBe(0);
    f.openMount(); const dispose = await pending; disposers.push(dispose);
    expect(inject).toContain('remote'); expect(inject).toContain('uiConversation'); expect(inject).not.toContain('remote.kanban');
    expect([...f.entries.keys()]).toEqual(['main:kanban', 'kanban.conversation:', 'conversation.chat.node:kanban-task-context', 'conversation.chat.node:kanban-stage-context', 'conversation.chat.node:kanban-stage-notice', 'conversation.chat.node:kanban-scripted-handoff', 'conversation.chat.node:kanban-task-message', 'sidebar.panellist:kanban', 'conversation.input.dock:kanban-decision-gate', 'conversation.input.dock:kanban-decision-questions', 'conversation.input.dock:kanban-session-diagnosis', 'tool.call.toolview:decision_request']);
    expect(f.entries.get('main:kanban')?.options.children).toEqual({ 'kanban.conversation': { kind: 'single', scope: 'session' } });
    expect(f.uiConversation.events.register).toHaveBeenCalledTimes(5);
    expect(f.entries.get('sidebar.panellist:kanban')?.options).toMatchObject({ label: 'Kanban', order: 80 });
    expect(f.nativeSelect).not.toHaveBeenCalled(); await dispose(); expect(f.unmount).toHaveBeenCalledOnce();
  });
  it('registers the decision gate above the question strip in the input dock', async () => {
    const f = await installed();
    const entry = f.entries.get('conversation.input.dock:kanban-decision-gate');
    expect(entry).toBeTruthy();
    expect(entry!.options).toMatchObject({ name: 'conversation.input.dock', id: 'kanban-decision-gate', order: 10 });
    expect(f.entries.get('conversation.input.dock:kanban-decision-questions')!.options.order).toBe(20);
    // A Session that belongs to no task presents nothing above its composer.
    const Gate = entry!.Component;
    const { container } = render(<Gate sessionId="ordinary-chat" />);
    expect(container.textContent).toBe('');
  });
  it('registers one Session diagnosis seat for every native conversation', async () => {
    const f = await installed();
    const entry = f.entries.get('conversation.input.dock:kanban-session-diagnosis');
    expect(entry).toBeTruthy();
    expect(entry!.options).toMatchObject({ name: 'conversation.input.dock', id: 'kanban-session-diagnosis', order: 30 });
    // An unread seat renders nothing instead of taking the composer down.
    const Seat = entry!.Component;
    const { container } = render(<Seat sessionId="a" />);
    expect(container.textContent).toBe('');
  });
  it('ordinary native chats get the fixed strip, the transcript row stays silent, and only scoped human text is sent', async () => {
    const f = await installed();
    const Dock = f.entries.get('conversation.input.dock:kanban-decision-questions')!.Component;
    const Summary = f.entries.get('tool.call.toolview:decision_request')!.Component;
    render(<><Dock sessionId="a" /><Summary sessionId="a" callId="call-a" phase="result" /></>);
    await screen.findByRole('form', { name: 'Questions from the agent' });
    expect(f.remote.questionsFollow).toHaveBeenCalledTimes(1);
    expect(f.remote.questionsFollow).toHaveBeenCalledWith({ sessionId: 'a' }, expect.any(AbortSignal));
    expect(screen.queryByText('Decision question')).toBeNull();
    expect(screen.queryByRole('button', { name: /Open questions|Review questions/ })).toBeNull();
    expect(screen.getByText('1 / 2').getAttribute('aria-live')).toBe('polite');
    const header = screen.getByRole('button', { name: /Questions from the agent/ });
    expect(header.getAttribute('aria-controls')).toBe(screen.getByRole('form', { name: 'Questions from the agent' }).querySelector('.kq-panel')?.id ?? '');
    fireEvent.click(header); expect(header.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(header); expect(header.getAttribute('aria-expanded')).toBe('true');
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'Use the approved native implementation.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: /Submit/ }));
    await waitFor(() => expect(f.prompt).toHaveBeenCalledOnce());
    expect(f.scope).toHaveBeenCalledWith('a');
    // The client hands the answer to the host boundary; the fake host then sends the one
    // queued human prompt, whose identity names the round it answers.
    expect(f.remote.admitQuestionAnswer).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'a', roundId: 'r' }));
    expect(f.prompt.mock.calls[0]?.[0]).toEqual([{ type: 'text', text: expect.stringContaining('Use the approved native implementation.') }]);
    expect(f.prompt.mock.calls[0]?.[1]).toBe('queue');
    expect(answeredRoundIdOf(f.prompt.mock.calls[0]?.[3])).toBe('r');
    // The strip leaves the dock before admission settles while the draft stays mounted.
    const strip = document.querySelector('form.kq-strip');
    expect(strip?.hasAttribute('hidden')).toBe(true);
    expect(strip?.getAttribute('aria-hidden')).toBe('true');
    await waitFor(() => expect(f.focusComposer).toHaveBeenCalled());
    expect(f.remote.command).not.toHaveBeenCalled(); expect(f.nativeSelect).not.toHaveBeenCalled();
  });
  it('restores the draft with the admission error when Submit fails', async () => {
    const f = await installed();
    const Dock = f.entries.get('conversation.input.dock:kanban-decision-questions')!.Component;
    render(<Dock sessionId="a" />);
    await screen.findByRole('form', { name: 'Questions from the agent' });
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'Use the approved native implementation.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Additional Notes' }), { target: { value: 'Keep the notes.' } });
    vi.mocked(f.prompt).mockRejectedValueOnce(new Error('Native message was not admitted.'));
    fireEvent.click(screen.getByRole('button', { name: /Submit/ }));
    expect(await screen.findByText('Native message was not admitted.')).toBeTruthy();
    const strip = document.querySelector('form.kq-strip');
    expect(strip?.hasAttribute('hidden')).toBe(false);
    expect((screen.getByRole('button', { name: 'Submit' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect((screen.getByLabelText('Your answer') as HTMLTextAreaElement).value).toBe('Use the approved native implementation.');
  });
  it('keeps a submitted round hidden across an unresolved frame and removes it when answered', async () => {
    const f = await installed();
    const Dock = f.entries.get('conversation.input.dock:kanban-decision-questions')!.Component;
    render(<Dock sessionId="a" />);
    await screen.findByRole('form', { name: 'Questions from the agent' });
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'Use the approved native implementation.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: /Submit/ }));
    await waitFor(() => expect(f.prompt).toHaveBeenCalledOnce());
    f.questionFeeds[0]!.push({ kind: 'update', rounds: [question] });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(document.querySelector('form.kq-strip')?.hasAttribute('hidden')).toBe(true);
    f.questionFeeds[0]!.push({ kind: 'update', rounds: [{ ...question, answered: true }] });
    await waitFor(() => expect(document.querySelector('form.kq-strip')).toBeNull());
  });
  it('keeps the submitted round when the feed drops it before admission settles', async () => {
    const f = await installed();
    const Dock = f.entries.get('conversation.input.dock:kanban-decision-questions')!.Component;
    let reject!: (reason: Error) => void;
    vi.mocked(f.prompt).mockImplementationOnce(() => new Promise<void>((_, no) => { reject = no; }));
    render(<Dock sessionId="a" />);
    await screen.findByRole('form', { name: 'Questions from the agent' });
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'Use the approved native implementation.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: /Submit/ }));
    await waitFor(() => expect(f.prompt).toHaveBeenCalledOnce());
    f.questionFeeds[0]!.push({ kind: 'update', rounds: [] });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(document.querySelector('form.kq-strip')?.hasAttribute('hidden')).toBe(true);
    reject(new Error('Native message was not admitted.'));
    expect(await screen.findByText('Native message was not admitted.')).toBeTruthy();
    expect(document.querySelector('form.kq-strip')?.hasAttribute('hidden')).toBe(false);
  });
  it('retires the dock when a normal reply answers the round', async () => {
    const f = await installed();
    const Dock = f.entries.get('conversation.input.dock:kanban-decision-questions')!.Component;
    render(<Dock sessionId="a" />);
    await screen.findByRole('form', { name: 'Questions from the agent' });
    f.questionFeeds[0]!.push({ kind: 'update', rounds: [{ ...question, answered: true }] });
    await waitFor(() => expect(document.querySelector('form.kq-strip')).toBeNull());
  });
  it('defers a newer round until the submitted round is confirmed', async () => {
    const newer: QuestionRound = { ...question, id: 'newer', turnId: '2', pages: [{ callId: 'call-b', sequence: 2, page: { question: 'Newest question', type: 'freetext' }, questionId: 'question:call-b', contentRevision: 0 }] };
    const f = await installed();
    const Dock = f.entries.get('conversation.input.dock:kanban-decision-questions')!.Component;
    render(<Dock sessionId="a" />);
    await screen.findByRole('form', { name: 'Questions from the agent' });
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'Use the approved native implementation.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: /Submit/ }));
    await waitFor(() => expect(f.prompt).toHaveBeenCalledOnce());
    f.questionFeeds[0]!.push({ kind: 'update', rounds: [question, newer] });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(document.querySelector('form.kq-strip')?.hasAttribute('hidden')).toBe(true);
    f.questionFeeds[0]!.push({ kind: 'update', rounds: [{ ...question, answered: true }, newer] });
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Newest question' })).toBeTruthy());
  });
  it('closes a question feed when its Dock unmounts', async () => {
    const f = await installed();
    const Dock = f.entries.get('conversation.input.dock:kanban-decision-questions')!.Component;
    const view = render(<Dock sessionId="a" />);
    await screen.findByRole('form', { name: 'Questions from the agent' });
    const feed = f.questionFeeds[0]!;
    const dispose = vi.spyOn(feed, 'dispose');
    view.unmount();
    await waitFor(() => expect(dispose).toHaveBeenCalled());
  });
  it('stacks every unresolved round and shows no strip once all rounds are answered', async () => {
    const older: QuestionRound = { ...question, id: 'older', turnId: '1', pages: [{ callId: 'call-a', sequence: 1, page: { question: 'Older question', type: 'freetext' }, questionId: 'question:call-a', contentRevision: 0 }] };
    const newer: QuestionRound = { ...question, id: 'newer', turnId: '2', pages: [{ callId: 'call-b', sequence: 2, page: { question: 'Newest question', type: 'freetext' }, questionId: 'question:call-b', contentRevision: 0 }] };
    const f = await installed([older, newer]);
    const Dock = f.entries.get('conversation.input.dock:kanban-decision-questions')!.Component;
    const first = render(<Dock sessionId="a" />);
    const forms = await screen.findAllByRole('form', { name: 'Questions from the agent' });
    expect(forms).toHaveLength(2);
    // The oldest block is expanded; the newer round starts collapsed below it.
    expect(screen.getByRole('heading', { name: 'Older question' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Newest question' })).toBeNull();
    first.unmount();
    const g = await installed([{ ...older, answered: true }, { ...newer, answered: true }]);
    const AnsweredDock = g.entries.get('conversation.input.dock:kanban-decision-questions')!.Component;
    const empty = render(<AnsweredDock sessionId="a" />);
    await waitFor(() => expect(g.remote.questionsFollow).toHaveBeenCalled());
    expect(empty.container.querySelector('form')).toBeNull();
  });
  it('restores a stored draft together with its round baseline', async () => {
    const stored: StoredQuestionDraft = {
      answers: { 'call-a': { choices: [], text: 'Stored answer.', other: '', notes: '' } },
      generalNotes: 'Stored notes.',
      active: { kind: 'page', callId: 'call-a' },
      updatedAt: '2026-11-12T10:00:00.000Z',
    };
    const f = await installed([question], { [question.id]: stored });
    const Dock = f.entries.get('conversation.input.dock:kanban-decision-questions')!.Component;
    render(<Dock sessionId="a" />);
    await screen.findByRole('form', { name: 'Questions from the agent' });
    expect((screen.getByLabelText('Your answer') as HTMLTextAreaElement).value).toBe('Stored answer.');
  });

  it('keeps a typed draft across a dock remount and sends it', async () => {
    const f = await installed();
    const Dock = f.entries.get('conversation.input.dock:kanban-decision-questions')!.Component;
    const first = render(<Dock sessionId="a" />);
    await screen.findByRole('form', { name: 'Questions from the agent' });
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'Kept across remounts.' } });
    first.unmount();
    // Unmount flushes the debounce window, so the answer reached the host before closing.
    expect(f.remote.saveQuestionDraft).toHaveBeenCalled();
    render(<Dock sessionId="a" />);
    await screen.findByRole('form', { name: 'Questions from the agent' });
    expect((screen.getByLabelText('Your answer') as HTMLTextAreaElement).value).toBe('Kept across remounts.');
  });

  it('saves a draft change after the debounce window', async () => {
    const f = await installed();
    const Dock = f.entries.get('conversation.input.dock:kanban-decision-questions')!.Component;
    render(<Dock sessionId="a" />);
    await screen.findByRole('form', { name: 'Questions from the agent' });
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'Saved soon.' } });
    await waitFor(() => expect(f.remote.saveQuestionDraft).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'a', roundId: question.id })), { timeout: 3000 });
    const request = f.remote.saveQuestionDraft.mock.calls.at(-1)![0] as { draft: { answers: Record<string, { text: string }> } };
    expect(request.draft.answers['call-a']?.text).toBe('Saved soon.');
  });

  it('keeps another unresolved round draft when a dismissal targets a stale round', async () => {
    const older: QuestionRound = { ...question, id: 'older', turnId: '1', pages: [{ callId: 'call-older', sequence: 1, page: { question: 'Older question', type: 'freetext' }, questionId: 'question:call-older', contentRevision: 0 }] };
    const stored: StoredQuestionDraft = {
      answers: { 'call-older': { choices: [], text: 'Older draft.', other: '', notes: '' } },
      generalNotes: '',
      active: { kind: 'page', callId: 'call-older' },
      updatedAt: '2026-11-12T10:00:00.000Z',
    };
    const f = await installed([older, question], { [older.id]: stored });
    const Dock = f.entries.get('conversation.input.dock:kanban-decision-questions')!.Component;
    vi.mocked(f.remote.dismissQuestions).mockResolvedValueOnce({ ok: true, value: { ok: false, error: { code: 'QUESTION_ROUND_NOT_FOUND', message: 'The round is gone.' } } });
    render(<Dock sessionId="a" />);
    const forms = await screen.findAllByRole('form', { name: 'Questions from the agent' });
    expect(forms).toHaveLength(2);
    // The older block owns the stored draft; open the newer one so its footer is reachable.
    expect((screen.getByLabelText('Your answer') as HTMLTextAreaElement).value).toBe('Older draft.');
    fireEvent.click(forms[1]!.querySelector('.kq-header') as HTMLElement);
    const dismissButtons = await screen.findAllByRole('button', { name: 'Dismiss' });
    fireEvent.click(dismissButtons.at(-1)!);
    await waitFor(() => expect(screen.getAllByRole('form', { name: 'Questions from the agent' })).toHaveLength(1));
    expect(screen.getByRole('heading', { name: 'Older question' })).toBeTruthy();
    expect((screen.getByLabelText('Your answer') as HTMLTextAreaElement).value).toBe('Older draft.');
    expect(f.remote.saveQuestionDraft).not.toHaveBeenCalledWith(expect.objectContaining({ draft: null }));
  });

  it('keeps the surviving round and its draft after a successful dismissal', async () => {
    const older: QuestionRound = { ...question, id: 'older', turnId: '1', pages: [{ callId: 'call-older', sequence: 1, page: { question: 'Older question', type: 'freetext' }, questionId: 'question:call-older', contentRevision: 0 }] };
    const stored: StoredQuestionDraft = {
      answers: { 'call-a': { choices: [], text: 'Surviving draft.', other: '', notes: '' } },
      generalNotes: '',
      active: { kind: 'page', callId: 'call-a' },
      updatedAt: '2026-11-12T10:00:00.000Z',
    };
    // Numeric turns keep the stack order deterministic, as the host's ids always are.
    const subject: QuestionRound = { ...question, turnId: '2' };
    const f = await installed([older, subject], { [subject.id]: stored });
    const Dock = f.entries.get('conversation.input.dock:kanban-decision-questions')!.Component;
    // The host dismisses only the older round and keeps the one that still owes an answer.
    vi.mocked(f.remote.dismissQuestions).mockResolvedValueOnce({ ok: true, value: { ok: true, value: [question] } });
    render(<Dock sessionId="a" />);
    const forms = await screen.findAllByRole('form', { name: 'Questions from the agent' });
    expect(forms).toHaveLength(2);
    // A newer round reaches the client through the feed before the command answers.
    // A later turn than the question round, so it sorts after it once the older round leaves.
    const newer: QuestionRound = { ...subject, id: 'newer', turnId: '3', pages: [{ callId: 'call-c', sequence: 1, page: { question: 'Newer question', type: 'freetext' }, questionId: 'question:call-c', contentRevision: 0 }] };
    f.questionFeeds[0]!.push({ kind: 'update', rounds: [older, subject, newer] });
    const formsNow = () => screen.getAllByRole('form', { name: 'Questions from the agent' });
    await waitFor(() => expect(formsNow()).toHaveLength(3));
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    // The acknowledgement names only the dismissal's target, so the newer round survives
    // even though the host's response list predates it.
    await waitFor(() => expect(formsNow()).toHaveLength(2));
    // The surviving round becomes the oldest, opens, and keeps its draft.
    expect(screen.getByRole('heading', { name: 'Choose the implementation' })).toBeTruthy();
    expect((screen.getByLabelText('Your answer') as HTMLTextAreaElement).value).toBe('Surviving draft.');
    expect(document.querySelectorAll('.kq-panel')).toHaveLength(1);
    expect(f.remote.saveQuestionDraft).not.toHaveBeenCalledWith(expect.objectContaining({ draft: null }));
  });

  it('clears a typed draft when the round becomes answered', async () => {
    const f = await installed();
    const Dock = f.entries.get('conversation.input.dock:kanban-decision-questions')!.Component;
    const first = render(<Dock sessionId="a" />);
    await screen.findByRole('form', { name: 'Questions from the agent' });
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'Draft that must die.' } });
    f.questionFeeds[0]!.push({ kind: 'update', rounds: [{ ...question, answered: true }] });
    await waitFor(() => expect(document.querySelector('form.kq-strip')).toBeNull());
    first.unmount();
    render(<Dock sessionId="a" />);
    await screen.findByRole('form', { name: 'Questions from the agent' });
    expect((screen.getByLabelText('Your answer') as HTMLTextAreaElement).value).toBe('');
  });

  it('owns native reference/provider binding, keeps visited conversations warm across tabs and sections, and releases with the drawer', async () => {
    const f = await installed(); const Main = f.entries.get('main:kanban')!.Component;
    const provider = vi.fn(({ session, children }: { session: SessionReference; children: ReactNode }) => <div data-testid="provided-session" data-session={session.sessionId}>{children}</div>);
    const conversationMounts = vi.fn(); const conversationUnmounts = vi.fn();
    function ConversationProbe() { useEffect(() => { conversationMounts(); return () => conversationUnmounts(); }, []); return <div>Conversation slot</div>; }
    const renderSlot = vi.fn(() => <ConversationProbe />);
    const rendered = render(<Main usePanelInfo={(select: (info: { activePanelId: string }) => unknown) => select({ activePanelId: 'kanban' })} SessionProvider={provider} renderSlot={renderSlot} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open task Native task' }));
    await waitFor(() => expect(screen.getByTestId('provided-session').getAttribute('data-session')).toBe('a'));
    expect(f.retain.mock.calls[0]?.[0]).toBe('a');
    // Lazy warmth: the unvisited second tab is not opened in the background.
    expect(f.retain).toHaveBeenCalledTimes(1); expect(renderSlot).toHaveBeenCalledWith('kanban.conversation', {});
    expect(conversationMounts).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('tab', { name: 'Agent 2' }));
    await waitFor(() => expect(screen.getByTestId('provided-session').getAttribute('data-session')).toBe('b'));
    expect(conversationMounts).toHaveBeenCalledTimes(2); expect(conversationUnmounts).toHaveBeenCalledTimes(1);
    // A visited conversation stays retained while the drawer is open.
    expect(f.references[0]?.release).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: 'Info' }));
    await waitFor(() => expect(screen.queryByTestId('provided-session')).toBeNull());
    expect(conversationMounts).toHaveBeenCalledTimes(2); expect(conversationUnmounts).toHaveBeenCalledTimes(2);
    expect(f.references[0]?.release).not.toHaveBeenCalled();
    expect(f.references[1]?.release).not.toHaveBeenCalled();
    expect(f.nativeSelect).not.toHaveBeenCalled();
    // Returning to Conversations reuses both warm leases.
    fireEvent.click(screen.getByRole('tab', { name: 'Conversations' }));
    await waitFor(() => expect(screen.getByTestId('provided-session').getAttribute('data-session')).toBe('b'));
    expect(f.retain).toHaveBeenCalledTimes(2);
    rendered.unmount();
    // Closing the drawer releases every visited lease; the catalog already held both.
    expect(f.references[0]?.release).toHaveBeenCalledOnce();
    expect(f.references[1]?.release).toHaveBeenCalledOnce();
    expect(f.refresh).not.toHaveBeenCalled();
  });
  it('keeps a drawer stage change out of the native composer', async () => {
    const f = await installed(); const Main = f.entries.get('main:kanban')!.Component;
    const provider = ({ children }: { children: ReactNode }) => <div data-testid="retained-body">{children}</div>;
    render(<Main usePanelInfo={(select: (value: { activePanelId: string | null }) => unknown) => select({ activePanelId: 'kanban' })} SessionProvider={provider} renderSlot={() => <div>Native slot body</div>} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open task Native task' }));
    await screen.findByTestId('retained-body');
    fireEvent.change(screen.getByRole('combobox', { name: 'Move task to' }), { target: { value: 'review' } });
    await waitFor(() => expect(f.remote.command).toHaveBeenCalledWith({ type: 'task.move', taskId: 'task', columnId: 'review' }));
    expect(f.requestDraftInitialization).not.toHaveBeenCalled();
    expect(f.focus).not.toHaveBeenCalled();
  });
  it('keeps an armed countdown running when the Kanban panel is hidden', async () => {
    const f = await installed(); const Main = f.entries.get('main:kanban')!.Component;
    const initial = (await f.remote.snapshot({}) as unknown as { value: { value: FullHostSnapshot } }).value.value;
    const moved = structuredClone(initial);
    const task = moved.state.hubs[0]!.tasks[0]!;
    task.columnId = 'review';
    task.instructionPending = { columnId: 'review', enteredAt: 42 };
    moved.sequence += 1; moved.stateRevision += 1;
    const cleared = structuredClone(moved);
    delete cleared.state.hubs[0]!.tasks[0]!.instructionPending;
    cleared.sequence += 1; cleared.stateRevision += 1;
    f.remote.command.mockImplementation(async (request: { type: string }) => ({ ok: true, value: { ok: true, value: request.type === 'task.runInstruction' ? cleared : moved } }));
    const provider = ({ children }: { children: ReactNode }) => <div>{children}</div>;
    const active = (select: (value: { activePanelId: string | null }) => unknown) => select({ activePanelId: 'kanban' });
    const inactive = (select: (value: { activePanelId: string | null }) => unknown) => select({ activePanelId: null });
    const view = render(<Main usePanelInfo={active} SessionProvider={provider} renderSlot={() => <div>Native slot body</div>} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open task Native task' }));
    await screen.findByRole('combobox', { name: 'Move task to' });
    vi.useFakeTimers();
    try {
      fireEvent.change(screen.getByRole('combobox', { name: 'Move task to' }), { target: { value: 'review' } });
      await act(async () => { for (let index = 0; index < 30; index += 1) await Promise.resolve(); });
      expect(document.querySelector('.kb-card-countdown')).toBeTruthy();
      view.rerender(<Main usePanelInfo={inactive} SessionProvider={provider} renderSlot={() => <div>Native slot body</div>} />);
      await act(async () => { for (let index = 0; index < 10; index += 1) await Promise.resolve(); });
      expect(screen.queryByText('Kanban')).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      await act(async () => { for (let index = 0; index < 20; index += 1) await Promise.resolve(); });
      const run = f.remote.command.mock.calls.map(([request]) => request).find(request => request?.type === 'task.runInstruction');
      expect(run).toMatchObject({ type: 'task.runInstruction', taskId: 'task', columnId: 'review', expectedEnteredAt: 42, expectedInstruction: 'Review **carefully**.' });
    } finally { vi.useRealTimers(); }
  });
  it.each(['board', 'hub'] as const)('keeps an armed countdown running after a %s switch in the production composition', async kind => {
    const f = await installed(); const Main = f.entries.get('main:kanban')!.Component;
    const initial = twoHubSnapshot();
    const moved = structuredClone(initial);
    const movedTask = moved.state.hubs[0]!.tasks[0]!;
    movedTask.columnId = 'review';
    movedTask.instructionPending = { columnId: 'review', enteredAt: 42 };
    moved.sequence += 1; moved.stateRevision += 1;
    const cleared = structuredClone(moved);
    delete cleared.state.hubs[0]!.tasks[0]!.instructionPending;
    cleared.sequence += 1; cleared.stateRevision += 1;
    f.remote.snapshot.mockResolvedValue({ ok: true, value: { ok: true, value: initial } });
    f.remote.command.mockImplementation(async (request: { type: string }) => ({
      ok: true,
      value: { ok: true, value: request.type === 'task.runInstruction' ? cleared : request.type === 'task.move' ? moved : initial },
    }));
    const provider = ({ children }: { children: ReactNode }) => <div>{children}</div>;
    const active = (select: (value: { activePanelId: string | null }) => unknown) => select({ activePanelId: 'kanban' });
    render(<Main usePanelInfo={active} SessionProvider={provider} renderSlot={() => <div>Native slot body</div>} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open task Native task' }));
    await screen.findByRole('combobox', { name: 'Move task to' });
    vi.useFakeTimers();
    try {
      fireEvent.change(screen.getByRole('combobox', { name: 'Move task to' }), { target: { value: 'review' } });
      await act(async () => { for (let index = 0; index < 30; index += 1) await Promise.resolve(); });
      expect(document.querySelector('.kb-card-countdown')).toBeTruthy();
      fireEvent.click(screen.getByRole('tab', { name: kind === 'board' ? 'Board 2' : 'Hub B' }));
      await act(async () => { for (let index = 0; index < 20; index += 1) await Promise.resolve(); });
      const issued = () => f.remote.command.mock.calls.map(([request]) => request).filter(request => request?.type === 'task.runInstruction');
      expect(issued()).toHaveLength(0);
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      await act(async () => { for (let index = 0; index < 20; index += 1) await Promise.resolve(); });
      expect(issued()).toHaveLength(1);
      expect(issued()[0]).toMatchObject({ type: 'task.runInstruction', taskId: 'task', columnId: 'review', expectedEnteredAt: 42, expectedInstruction: 'Review **carefully**.' });
      expect(issued()[0]).not.toHaveProperty('hubId');
    } finally { vi.useRealTimers(); }
  });
  it('preserves filters and selected task across native page switches while releasing the composer', async () => {
    const f = await installed(); const Main = f.entries.get('main:kanban')!.Component;
    const provider = ({ children }: { children: ReactNode }) => <div data-testid="retained-body">{children}</div>;
    const props = { SessionProvider: provider, renderSlot: () => <div>Native slot body</div> };
    const active = (select: (value: { activePanelId: string | null }) => unknown) => select({ activePanelId: 'kanban' });
    const inactive = (select: (value: { activePanelId: string | null }) => unknown) => select({ activePanelId: null });
    const mounted = render(<Main {...props} usePanelInfo={active} />);
    await screen.findByRole('button', { name: /^Filter tasks/ });
    openFilterPopoverByClick();
    fireEvent.change(await screen.findByRole('searchbox', { name: 'Search tasks' }), { target: { value: 'Native' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Project filter' }), { target: { value: 'p' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Open task Native task' }));
    await screen.findByTestId('retained-body');
    mounted.rerender(<Main {...props} usePanelInfo={inactive} />);
    await waitFor(() => expect(f.references[0]?.release).toHaveBeenCalled());
    expect(screen.queryByRole('region', { name: 'Kanban' })).toBeNull();
    expect(screen.queryByTestId('retained-body')).toBeNull();
    mounted.rerender(<Main {...props} usePanelInfo={active} />);
    await screen.findByRole('button', { name: /^Filter tasks/ });
    openFilterPopoverByClick();
    const search = await screen.findByRole('searchbox', { name: 'Search tasks' }) as HTMLInputElement;
    await waitFor(() => expect(search.value).toBe('Native'));
    expect((screen.getByRole('combobox', { name: 'Project filter' }) as HTMLSelectElement).value).toBe('p');
    await screen.findByRole('heading', { name: 'Native task', level: 2 });
    await screen.findByTestId('retained-body');
    expect(f.retain).toHaveBeenCalledTimes(2); expect(f.nativeSelect).not.toHaveBeenCalled();
  });
  it('renders the public conversation window for a retained task session', async () => {
    const f = await installed(); const Seat = f.entries.get('kanban.conversation:')!.Component;
    const factory = vi.fn((_name: unknown, _input: unknown, _options: unknown) => <div>Native conversation window</div>);
    render(<Seat sessionId="a" useSession={(select: (value: object) => unknown) => select({ openState: 'open', blank: true })} renderFactorySlot={factory} />);
    expect(factory).toHaveBeenCalledWith('conversation.window', { variant: 'embedded' }, { fallback: expect.anything() });
    expect(screen.getByText('Native conversation window')).toBeTruthy();
    expect(f.nativeSelect).not.toHaveBeenCalled();
  });
  it('mounts the public window on a failed open and leaves the message to the host and the diagnosis seat', async () => {
    const f = await installed(); const Seat = f.entries.get('kanban.conversation:')!.Component;
    const factory = vi.fn(() => <div>Native conversation window</div>);
    render(<Seat sessionId="a" useSession={(select: (value: object) => unknown) => select({ openState: 'error', openError: { message: 'history unavailable' } })} renderFactorySlot={factory} />);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Native conversation window')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body.textContent).not.toContain('Close and reopen');
  });

  it('dismisses the question round through the bridge without sending a native message', async () => {
    const f = await installed();
    const Dock = f.entries.get('conversation.input.dock:kanban-decision-questions')!.Component;
    render(<Dock sessionId="a" />);
    await screen.findByRole('form', { name: 'Questions from the agent' });
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(f.remote.dismissQuestions).toHaveBeenCalledWith({ sessionId: 'a', roundId: 'r' }));
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Questions from the agent' })).toBeNull());
    expect(f.prompt).not.toHaveBeenCalled();
  });
});
