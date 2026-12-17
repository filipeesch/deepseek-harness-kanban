// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { BoardView } from '../../src/client/board.js';
import { BoardsSection } from '../../src/client/settings/boards/boards-section.js';
import type { WorkflowImportEntry } from '../../src/shared/types.js';
import { fakeApi, fixture } from './helpers.js';
import { ARCHIVE_FILE, fakeTransferPort, importEntry, importPlan, importResult, prepared, transferApi } from './transfer-support.js';

afterEach(cleanup);

function mountWithTwoBoards() {
  const data = fixture();
  const hub = data.state.hubs[0]!;
  hub.boards = [...hub.boards, { ...hub.boards[0]!, id: 'board-2', name: 'Second board' }];
  const mock = fakeApi(data);
  const user = userEvent.setup();
  render(<BoardView api={mock.api} renderConversation={() => null} />);
  return { mock, user };
}

describe('editing a board from the Boards section', () => {
  it('edits the board it was opened for and leaves the active board alone', async () => {
    const { mock, user } = mountWithTwoBoards();
    await screen.findByRole('button', { name: 'Open task Alpha task' });
    expect(screen.getByRole('tab', { name: /Delivery/ }).getAttribute('aria-selected')).toBe('true');
    await user.click(screen.getByRole('button', { name: 'Configuration' }));
    await user.click(screen.getByRole('tab', { name: 'Boards' }));
    await user.click(screen.getByRole('button', { name: 'Edit board Second board' }));
    const name = screen.getByRole('textbox', { name: 'Board name' });
    await user.clear(name);
    await user.type(name, 'Second renamed');
    await user.click(screen.getByRole('button', { name: 'Save board name' }));
    await waitFor(() => expect(mock.command).toHaveBeenCalledWith(expect.objectContaining({ type: 'board.rename', boardId: 'board-2', name: 'Second renamed' })));
    expect(mock.command).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'board.rename', boardId: 'board-1' }));
    expect(screen.getByRole('tab', { name: /Delivery/ }).getAttribute('aria-selected')).toBe('true');
  });
});

function mountSectionWithTransfer(options: { entries?: WorkflowImportEntry[] } = {}) {
  const data = fixture();
  const hub = data.state.hubs[0]!;
  hub.boards = [...hub.boards, { ...hub.boards[0]!, id: 'board-2', name: 'Second board' }];
  const mock = transferApi(fakeApi(data).api, {
    prepare: prepared(),
    plan: importPlan(options.entries ?? [importEntry({ name: 'Fresh' })]),
    result: importResult({ outcomes: [{ name: 'Fresh', status: 'created', boardId: 'board-3' }] }),
  });
  const files = fakeTransferPort({ chosen: ARCHIVE_FILE });
  const user = userEvent.setup();
  const view = render(<BoardsSection hub={hub} run={request => mock.api.command(request)} api={mock.api} files={files} />);
  return { mock, user, files, view, hub };
}

describe('transfer actions in the Boards section', () => {
  it('presents Export and Import as section actions and not per row', () => {
    mountSectionWithTransfer();
    expect(screen.getByRole('button', { name: 'Export hub' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Import hub' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Export board Delivery' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Import board Delivery' })).toBeNull();
  });

  it('offers no transfer action on a host without the transfer methods', () => {
    const data = fixture();
    const mock = fakeApi(data);
    render(<BoardsSection hub={data.state.hubs[0]!} run={request => mock.api.command(request)} api={mock.api} files={fakeTransferPort()} />);
    expect(screen.queryByRole('button', { name: 'Export hub' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Import hub' })).toBeNull();
  });

  it('opens the transfer dialogs above the list without touching a board', async () => {
    const { user } = mountSectionWithTransfer();
    await user.click(screen.getByRole('button', { name: 'Export hub' }));
    await screen.findByRole('heading', { name: 'Export hub' });
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.click(screen.getByRole('button', { name: 'Import hub' }));
    await screen.findByRole('heading', { name: 'Import hub' });
    expect(screen.queryByText(/Board configuration/)).toBeNull();
  });

  it('hands the uploaded archive to the import command and keeps the list current', async () => {
    const { mock, user } = mountSectionWithTransfer();
    await user.click(screen.getByRole('button', { name: 'Import hub' }));
    await screen.findByRole('heading', { name: 'Import hub' });
    await user.click(screen.getByRole('button', { name: /Choose file/ }));
    await screen.findByText('Fresh');
    await user.click(screen.getByRole('button', { name: 'Import' }));
    await screen.findByText('Import finished.');
    expect(mock.command).toHaveBeenCalledWith(expect.objectContaining({ type: 'hub.transfer.import', uploadId: 'upload-1' }));
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByRole('button', { name: 'Edit board Delivery' })).toBeTruthy();
  });
});
