// @vitest-environment jsdom
import React, { useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { TaskDrawer } from '../../src/client/drawer.js';
import type { ConversationSurfaceMode } from '../../src/client/conversation-surface.js';
import { createTaskPageState, type TaskPageState } from '../../src/client/page-state.js';
import { EMPTY_ATTENTION, NO_PENDING_USER_WORK, type Attention } from '../../src/shared/types.js';
import { pendingUserWork } from '../../src/domain/pending-user-work.js';
import { deferred, fakeApi, fixture, type TestSnapshot } from './helpers.js';

afterEach(cleanup);

function attention(overrides: Partial<Attention> = {}): Attention {
  return { ...EMPTY_ATTENTION, pending: NO_PENDING_USER_WORK, ...overrides };
}

/** The reported setup: two open conversations, the second the streaming stage agent's. */
function stageAgentFixture(): TestSnapshot {
  const data = fixture();
  const task = data.state.tasks[0]!;
  task.sessionIds = ['s1', 's2'];
  task.sessionRoles = { s2: { agent: 'reviewer' } };
  const workflow = data.state.workflow;
  workflow.columns.find(column => column.id === 'intake')!.agent = 'reviewer';
  workflow.agents = [{ id: 'reviewer', name: 'Reviewer' }];
  return data;
}

/** A native stand-in whose draft proves the surface was not remounted by a passive update. */
function DraftConversation({ id }: { id: string }) {
  const [draft, setDraft] = useState('Keep this draft.');
  return <input data-testid={'native-' + id} aria-label={'Draft for ' + id} value={draft} onChange={event => setDraft(event.target.value)} />;
}

function mount(options: {
  data?: TestSnapshot;
  page?: (state: TaskPageState) => void;
  conversationAttention?: Readonly<Record<string, Attention>>;
  renderConversation?: (id: string) => React.ReactNode;
} = {}) {
  const data = options.data ?? stageAgentFixture();
  const mock = fakeApi(data);
  const drawConversation = options.renderConversation ?? ((id: string) => <div data-testid={'native-' + id} />);
  const renderConversation = vi.fn((id: string, _mode?: ConversationSurfaceMode): React.ReactNode => drawConversation(id));
  const viewState = createTaskPageState();
  options.page?.(viewState);
  const controls: { showAttention: (next: Readonly<Record<string, Attention>>) => void } = { showAttention: () => {} };
  function Harness() {
    const [snapshot, setSnapshot] = useState<TestSnapshot>(data);
    const [conversationAttention, setConversationAttention] = useState(options.conversationAttention ?? {});
    controls.showAttention = next => setConversationAttention(next);
    useEffect(() => mock.api.subscribe(value => setSnapshot(value as TestSnapshot)), []);
    return <TaskDrawer
      task={snapshot.state.tasks[0]!}
      state={snapshot.state}
      api={mock.api}
      run={mock.api.command}
      renderConversation={renderConversation}
      onClose={() => {}}
      onMove={async () => true}
      onDanger={() => {}}
      viewState={viewState}
      conversationAttention={conversationAttention}
    />;
  }
  const view = render(<Harness />);
  return {
    ...mock,
    viewState,
    renderConversation,
    // One passive conversation update: the streaming turn keeps reporting, the task refreshes.
    showAttention: (next: Readonly<Record<string, Attention>>) => act(() => { controls.showAttention(next); }),
    refresh: () => { act(() => { mock.publish(); }); },
  };
}

async function tabOf(name: RegExp | string): Promise<HTMLElement> {
  const tabs = await screen.findByRole('tablist', { name: 'Agent conversations' });
  return within(tabs).getByRole('tab', { name });
}

function ringOf(tab: HTMLElement): Element | null {
  return tab.querySelector('.kb-tab-execution');
}

describe('conversation tab selection', () => {
  it('keeps the first switch away from the streaming stage conversation after a reopen', async () => {
    const f = mount({
      conversationAttention: { s1: attention(), s2: attention({ running: true }) },
      page: state => { state.view = { kind: 'conversation', sessionId: 's2', selectionRequired: false }; },
      renderConversation: id => <DraftConversation id={id} />,
    });
    const first = await tabOf(/Agent 1/);
    const second = await tabOf(/Agent 2/);
    await waitFor(() => expect(second.getAttribute('aria-selected')).toBe('true'));

    const user = userEvent.setup();
    await user.click(first);
    await waitFor(() => expect(first.getAttribute('aria-selected')).toBe('true'));
    expect(second.getAttribute('aria-selected')).toBe('false');
    expect(screen.getByTestId('native-s1')).toBeTruthy();
    expect(screen.queryByTestId('native-s2')).toBeNull();
    expect(document.activeElement).toBe(first);

    // The stage conversation keeps streaming and the task refreshes underneath.
    f.showAttention({ s1: attention(), s2: attention({ running: true, unread: true }) });
    f.refresh();
    await waitFor(() => expect(ringOf(second)).not.toBeNull());
    expect(first.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('native-s1')).toBeTruthy();

    // The person's draft on the selected conversation survives every passive update.
    const draft = screen.getByLabelText('Draft for s1') as HTMLInputElement;
    fireEvent.change(draft, { target: { value: 'Still my draft.' } });
    f.showAttention({ s1: attention(), s2: attention({ running: true }) });
    await waitFor(() => expect(ringOf(second)).not.toBeNull());
    expect((screen.getByLabelText('Draft for s1') as HTMLInputElement).value).toBe('Still my draft.');
    expect(first.getAttribute('aria-selected')).toBe('true');
  });

  it('selects by keyboard without the stage agent reclaiming the tab', async () => {
    mount({
      conversationAttention: { s1: attention(), s2: attention({ running: true }) },
      page: state => { state.view = { kind: 'conversation', sessionId: 's2', selectionRequired: false }; },
    });
    const first = await tabOf(/Agent 1/);
    const second = await tabOf(/Agent 2/);
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    await waitFor(() => expect(second.getAttribute('aria-selected')).toBe('true'));
    expect(second.getAttribute('tabIndex')).toBe('0');
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second, { key: 'ArrowLeft' });
    await waitFor(() => expect(first.getAttribute('aria-selected')).toBe('true'));
    expect(document.activeElement).toBe(first);
    expect(first.getAttribute('aria-selected')).toBe('true');
  });

  it('keeps the selected conversation through a stage change and a later stage-agent tab', async () => {
    const data = stageAgentFixture();
    const task = data.state.tasks[0]!;
    task.sessionIds = ['s1'];
    delete task.sessionRoles;
    const f = mount({ data, conversationAttention: { s1: attention() } });
    const first = await tabOf(/Agent 1/);
    await waitFor(() => expect(first.getAttribute('aria-selected')).toBe('true'));

    // The task moves to a stage that names another agent; its conversation arrives later.
    const moved = f.get();
    moved.state.tasks[0]!.columnId = 'review';
    act(() => { f.publish(moved); });
    await screen.findByRole('tablist', { name: 'Agent conversations' });
    expect(first.getAttribute('aria-selected')).toBe('true');

    const arrived = f.get();
    arrived.state.tasks[0]!.sessionIds = ['s1', 's2'];
    arrived.state.tasks[0]!.sessionRoles = { s2: { agent: 'reviewer' } };
    act(() => { f.publish(arrived); });
    const second = await tabOf(/Agent 2/);
    await waitFor(() => expect(second).toBeTruthy());
    expect(first.getAttribute('aria-selected')).toBe('true');
    expect(second.getAttribute('aria-selected')).toBe('false');
    expect(screen.getByTestId('native-s1')).toBeTruthy();

    // Selecting the stage agent's tab is still explicit and immediate.
    fireEvent.click(second);
    await waitFor(() => expect(second.getAttribute('aria-selected')).toBe('true'));
    expect(screen.getByTestId('native-s2')).toBeTruthy();
  });

  it('falls back to an open tab when the selected conversation closes', async () => {
    const f = mount({
      conversationAttention: { s1: attention(), s2: attention({ running: true }) },
      page: state => { state.view = { kind: 'conversation', sessionId: 's2', selectionRequired: false }; },
    });
    const first = await tabOf(/Agent 1/);
    const second = await tabOf(/Agent 2/);
    await waitFor(() => expect(second.getAttribute('aria-selected')).toBe('true'));

    const closed = f.get();
    closed.state.tasks[0]!.closedSessionIds = ['s2'];
    act(() => { f.publish(closed); });
    await waitFor(() => expect(first.getAttribute('aria-selected')).toBe('true'));
    expect(screen.getByTestId('native-s1')).toBeTruthy();
    expect(screen.queryByTestId('native-s2')).toBeNull();
  });

  it('keeps a newer selection when a reopen completes late', async () => {
    const data = stageAgentFixture();
    const task = data.state.tasks[0]!;
    task.sessionIds = ['s1', 's2', 's3'];
    task.closedSessionIds = ['s2'];
    const f = mount({ data, conversationAttention: { s1: attention(), s3: attention({ running: true }) } });
    const first = await tabOf(/Agent 1/);
    const third = await tabOf(/Agent 3/);
    await waitFor(() => expect(first.getAttribute('aria-selected')).toBe('true'));

    const pending = deferred<TestSnapshot>();
    vi.mocked(f.command).mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole('button', { name: '1 closed conversation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reopen Agent 2' }));
    // The person moves to another tab while the host is still reopening.
    const user = userEvent.setup();
    await user.click(third);
    await waitFor(() => expect(third.getAttribute('aria-selected')).toBe('true'));

    const reopened = f.get();
    reopened.state.tasks[0]!.closedSessionIds = [];
    await act(async () => { f.publish(reopened); pending.resolve(reopened); await Promise.resolve(); });

    const second = await tabOf(/Agent 2/);
    expect(second).toBeTruthy();
    expect(third.getAttribute('aria-selected')).toBe('true');
    expect(second.getAttribute('aria-selected')).toBe('false');
    expect(screen.getByTestId('native-s3')).toBeTruthy();
    expect(document.activeElement).toBe(third);
  });

  it('keeps a reopen selection when it is still the current choice', async () => {
    const data = stageAgentFixture();
    data.state.tasks[0]!.closedSessionIds = ['s2'];
    mount({ data, conversationAttention: { s1: attention(), s2: attention({ running: true }) } });
    await tabOf(/Agent 1/);
    fireEvent.click(screen.getByRole('button', { name: '1 closed conversation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reopen Agent 2' }));
    const second = await tabOf(/Agent 2/);
    await waitFor(() => expect(second.getAttribute('aria-selected')).toBe('true'));
    await waitFor(() => expect(document.activeElement).toBe(second));
  });
});

describe('conversation tab execution ring', () => {
  it('marks only the tab whose conversation owns execution', async () => {
    mount({ conversationAttention: { s1: attention({ running: true }), s2: attention({ unread: true }) } });
    const first = await tabOf(/Agent 1 Agent running/);
    const second = await tabOf(/Agent 2 Unread messages/);
    expect(ringOf(first)).not.toBeNull();
    // The tab's own tooltip carries the fact; the decorative ring is not a separate target.
    expect(ringOf(first)!.getAttribute('title')).toBeNull();
    expect(first.getAttribute('title')).toBe('s1 — Agent running');
    expect(second.getAttribute('title')).toBe('s2 — Unread messages');
    expect(second.querySelectorAll('.kb-dot')).toHaveLength(1);
    expect(first.querySelectorAll('.kb-dot')).toHaveLength(0);
  });

  it('shows the ring on selected and inactive tabs and clears it when its conversation settles', async () => {
    const f = mount({ conversationAttention: { s1: attention(), s2: attention({ running: true }) } });
    const first = await tabOf(/Agent 1/);
    const second = await tabOf(/Agent 2 Agent running/);
    await waitFor(() => expect(first.getAttribute('aria-selected')).toBe('true'));
    expect(ringOf(first)).toBeNull();
    expect(ringOf(second)).not.toBeNull();

    fireEvent.click(second);
    await waitFor(() => expect(second.getAttribute('aria-selected')).toBe('true'));
    expect(ringOf(second)).not.toBeNull();

    f.showAttention({ s1: attention(), s2: attention({ unread: true }) });
    await waitFor(() => expect(ringOf(second)).toBeNull());
    expect(within(second).getByText(/Unread messages/)).toBeTruthy();
  });

  it('keeps the ring decorative, ordered before the attention dots, and silent to live regions', async () => {
    mount({ conversationAttention: { s1: attention(), s2: attention({ running: true, unread: true, awaitingReply: true }) } });
    const second = await tabOf(/Agent 2 Agent running, Unread messages, Awaiting reply/);
    const ring = ringOf(second)!;
    expect(ring.getAttribute('aria-hidden')).toBe('true');
    expect(ring.getAttribute('tabindex')).toBeNull();
    expect(ring.getAttribute('role')).toBeNull();
    expect(ring.nextElementSibling?.classList.contains('kb-attention-dots')).toBe(true);
    expect(second.querySelectorAll('.kb-dot')).toHaveLength(2);
    expect(second.querySelectorAll('.kb-sr')).toHaveLength(1);
    expect(second.querySelectorAll('[role="status"]')).toHaveLength(0);
  });

  it('carries the full title and every applicable fact in the tab tooltip', async () => {
    const data = stageAgentFixture();
    data.state.tasks[0]!.sessionIds = ['s1', 's2', 's3', 's4'];
    mount({
      data,
      conversationAttention: {
        s1: attention({ running: true }),
        s2: attention({ running: true, unread: true }),
        s3: attention({ awaitingReply: true }),
        s4: attention(),
      },
    });
    const runningOnly = await tabOf(/Agent 1 Agent running/);
    const coexistence = await tabOf(/Agent 2 Agent running, Unread messages/);
    const attentionOnly = await tabOf(/Agent 3 Awaiting reply/);
    const idle = await tabOf(/Agent 4/);
    expect(runningOnly.getAttribute('title')).toBe('s1 — Agent running');
    expect(coexistence.getAttribute('title')).toBe('s2 — Agent running, Unread messages');
    expect(attentionOnly.getAttribute('title')).toBe('s3 — Awaiting reply');
    expect(idle.getAttribute('title')).toBe('s4');
    // No decorative mark inside the tab offers its own hover target or tooltip.
    for (const tab of [runningOnly, coexistence, attentionOnly, idle]) expect(tab.querySelectorAll('[title]')).toHaveLength(0);
    // The accessible name still carries the same facts.
    expect(coexistence.textContent).toContain('Agent running, Unread messages');
  });

  it('does not mark background work, pending questions, or task-level activity as execution', async () => {
    mount({
      conversationAttention: {
        s1: attention({ background: [{ kind: 'job', label: 'Run tests' }, { kind: 'schedule', label: 'Wake later' }], pending: pendingUserWork(['queued-prompt', 'native-question'], 1) }),
        s2: attention(),
      },
    });
    const first = await tabOf(/Agent 1/);
    const second = await tabOf(/Agent 2/);
    expect(ringOf(first)).toBeNull();
    expect(ringOf(second)).toBeNull();
    // The section's own activity indicator is unchanged by the per-tab ring.
    expect(document.querySelectorAll('.kb-tab-execution')).toHaveLength(0);
  });
});
