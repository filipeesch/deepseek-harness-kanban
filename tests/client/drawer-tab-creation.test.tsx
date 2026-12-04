// @vitest-environment jsdom
import React, { useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { TaskDrawer } from '../../src/client/drawer.js';
import type { ConversationSurfaceMode } from '../../src/client/conversation-surface.js';
import { createTaskPageState } from '../../src/client/page-state.js';
import type { Attention } from '../../src/shared/types.js';
import { deferred, fakeApi, fixture, type TestSnapshot } from './helpers.js';
import { PresetProvider, presetPort } from './agent-preset-fixture.js';

afterEach(cleanup);

/** A native stand-in whose own draft survives every passive update. */
function DraftConversation({ id }: { id: string }) {
  const [draft, setDraft] = useState('Keep this draft.');
  return <input data-testid={'native-' + id} aria-label={'Draft for ' + id} value={draft} onChange={event => setDraft(event.target.value)} />;
}

/**
 * One task drawer that can be closed and reopened on the same page state, so a delayed
 * creation outcome can be resolved while a different drawer lifetime is mounted.
 */
function stage(preset = presetPort()) {
  const data = fixture();
  const mock = fakeApi(data);
  const viewState = createTaskPageState();
  const drawConversation = (id: string) => <DraftConversation id={id} />;
  const renderConversation = vi.fn((id: string, _mode?: ConversationSurfaceMode): React.ReactNode => drawConversation(id));
  function Harness() {
    const [snapshot, setSnapshot] = useState<TestSnapshot>(mock.get());
    useEffect(() => mock.api.subscribe(value => setSnapshot(value as TestSnapshot)), []);
    return <PresetProvider port={preset}><TaskDrawer
      task={snapshot.state.tasks[0]!}
      state={snapshot.state}
      api={mock.api}
      run={mock.api.command}
      renderConversation={renderConversation}
      onClose={() => {}}
      onMove={async () => true}
      onDanger={() => {}}
      viewState={viewState}
      conversationAttention={{ s1: emptyAttention(), s2: emptyAttention() } as Readonly<Record<string, Attention>>}
    /></PresetProvider>;
  }
  return {
    ...mock,
    viewState,
    renderConversation,
    show: () => render(<Harness />),
    reopen: () => { cleanup(); return render(<Harness />); },
    refresh: () => { act(() => { mock.publish(); }); },
  };
}

function emptyAttention(): Attention {
  return { running: false, background: [], unread: false, awaitingReply: false, failed: false, pending: { kinds: [], queuedPrompts: 0 } };
}

async function tabOf(name: RegExp | string): Promise<HTMLElement> {
  const tabs = await screen.findByRole('tablist', { name: 'Agent conversations' });
  return within(tabs).getByRole('tab', { name });
}

describe('conversation creation owned by one drawer lifetime', () => {
  it('keeps a reopened drawer on its chosen tab when an earlier preset selection completes', async () => {
    const selection = deferred<{ ok: boolean; message?: string }>();
    const select = vi.fn(() => selection.promise);
    const f = stage(presetPort({ select }));
    f.show();
    await tabOf(/Agent 1/);
    fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
    fireEvent.click(await screen.findByRole('button', { name: /^PTC/ }));
    await waitFor(() => expect(select).toHaveBeenCalledOnce());

    // The drawer closes and reopens on the same page state while the preset is in flight.
    f.reopen();
    const second = await tabOf(/Agent 2/);
    const user = userEvent.setup();
    await user.click(second);
    await waitFor(() => expect(second.getAttribute('aria-selected')).toBe('true'));
    const draft = screen.getByLabelText('Draft for s2') as HTMLInputElement;
    fireEvent.change(draft, { target: { value: 'Mine, typed here.' } });

    await act(async () => { selection.resolve({ ok: true }); await Promise.resolve(); });
    // The next render of the new drawer is where a stale write would show up.
    f.refresh();
    await screen.findByRole('tab', { name: /Agent 3/ });

    expect(second.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: /Agent 3/ }).getAttribute('aria-selected')).toBe('false');
    expect(screen.getByTestId('native-s2')).toBeTruthy();
    expect((screen.getByLabelText('Draft for s2') as HTMLInputElement).value).toBe('Mine, typed here.');
    expect(document.activeElement).toBe(second);
  });

  it('does not require an explicit selection in a reopened drawer after a stale invalid receipt', async () => {
    const creation = deferred<TestSnapshot>();
    const select = vi.fn(async () => ({ ok: true }));
    const f = stage(presetPort({ select }));
    vi.mocked(f.command).mockReturnValueOnce(creation.promise);
    f.show();
    await tabOf(/Agent 1/);
    fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Standard/ }));
    await waitFor(() => expect(f.command).toHaveBeenCalledWith({ type: 'conversation.create', taskId: 't1' }));

    f.reopen();
    const second = await tabOf(/Agent 2/);
    const user = userEvent.setup();
    await user.click(second);
    await waitFor(() => expect(second.getAttribute('aria-selected')).toBe('true'));

    // The receipt cannot identify the conversation; it arrived after this flow stopped
    // owning the drawer, so it must not require a selection in the new one.
    await act(async () => { creation.resolve(fixture()); await Promise.resolve(); });
    f.refresh();

    expect(second.getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByText('Select a conversation tab explicitly before creating another conversation.')).toBeNull();
    expect(screen.queryByText('CREATION_RECEIPT_REQUIRED')).toBeNull();
    expect((screen.getByRole('button', { name: 'New conversation' }) as HTMLButtonElement).disabled).toBe(false);
    // An invalid receipt names no safe session, so no preset is applied anywhere.
    expect(select).not.toHaveBeenCalled();
  });


  it('applies the chosen preset to a late created conversation without retargeting the reopened drawer', async () => {
    const creation = deferred<TestSnapshot>();
    const select = vi.fn(async () => ({ ok: true }));
    const f = stage(presetPort({ select }));
    vi.mocked(f.command).mockReturnValueOnce(creation.promise);
    f.show();
    await tabOf(/Agent 1/);
    // The non-default card is the explicit choice that must reach the created session.
    fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
    fireEvent.click(await screen.findByRole('button', { name: /^PTC/ }));
    await waitFor(() => expect(f.command).toHaveBeenCalledWith({ type: 'conversation.create', taskId: 't1' }));

    f.reopen();
    const second = await tabOf(/Agent 2/);
    const user = userEvent.setup();
    await user.click(second);
    await waitFor(() => expect(second.getAttribute('aria-selected')).toBe('true'));
    const draft = screen.getByLabelText('Draft for s2') as HTMLInputElement;
    fireEvent.change(draft, { target: { value: 'Mine, typed here.' } });

    // The host reports the created conversation and the receipt after the drawer reopened.
    const created = f.get();
    created.state.tasks[0]!.sessionIds.push('s9');
    await act(async () => {
      f.publish(created);
      creation.resolve({ ...created, commandReceipt: { kind: 'conversation', id: 's9' } } as TestSnapshot);
      await Promise.resolve();
    });
    f.refresh();

    // It is available as a tab, and it never replaces the newer choice.
    const createdTab = await tabOf(/Agent 3/);
    expect(createdTab.getAttribute('aria-selected')).toBe('false');
    // The explicit card choice reached the exact validated session, once.
    expect(select).toHaveBeenCalledOnce();
    expect(select).toHaveBeenCalledWith('s9', 'ptc');
    expect(second.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('native-s2')).toBeTruthy();
    expect((screen.getByLabelText('Draft for s2') as HTMLInputElement).value).toBe('Mine, typed here.');
    expect(document.activeElement).toBe(second);
    expect(screen.queryByText('CREATION_RECEIPT_REQUIRED')).toBeNull();
  });

  it('still selects and focuses the new tab for a current plus action', async () => {
    const f = stage();
    f.show();
    await tabOf(/Agent 1/);
    fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Standard/ }));
    const third = await tabOf(/Agent 3/);
    await waitFor(() => expect(third.getAttribute('aria-selected')).toBe('true'));
    await waitFor(() => expect(document.activeElement).toBe(third));
    expect(screen.getByTestId('native-s3')).toBeTruthy();
  });
});
