// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { ExportBoardsDialog } from '../../src/client/settings/boards/export-dialogs.js';
import { decodeTransferExportQuery } from '../../src/shared/transfer-routes.js';
import type { TransferPrepareResult } from '../../src/shared/types.js';
import { fakeApi, fixture } from './helpers.js';
import { fakeTransferPort, prepared, transferApi, type TransferApiOptions } from './transfer-support.js';

afterEach(cleanup);

function mount(options: TransferApiOptions & { withApi?: boolean } = {}) {
  const data = fixture();
  const hub = data.state.hubs[0]!;
  hub.boards = [...hub.boards, { ...hub.boards[0]!, id: 'board-2', name: 'Second board' }];
  const mock = transferApi(fakeApi(data).api, options.withApi === false ? {} : { prepare: prepared(), ...options });
  const files = fakeTransferPort();
  const user = userEvent.setup();
  render(<ExportBoardsDialog hub={hub} {...(options.withApi === false ? {} : { api: mock.api })} files={files} onClose={() => undefined} progressIntervalMs={5} />);
  return { mock, files, user, hub };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const level = (board: string, name: string) => within(screen.getByRole('radiogroup', { name: 'Level for ' + board })).getByRole('radio', { name });

async function prepareWithTasks(user: ReturnType<typeof userEvent.setup>) {
  await user.click(level('Delivery', 'Configuration and tasks'));
  await user.click(button('Prepare export'));
  await screen.findByRole('group', { name: 'Estimated size' });
}

describe('export dialog selection', () => {
  it('lists every board with an inclusion control and a level control once selected', () => {
    mount();
    expect(screen.getByRole('checkbox', { name: 'Include board Delivery' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Include board Second board' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('2 boards selected');
    expect(level('Delivery', 'Configuration only').getAttribute('aria-checked')).toBe('true');
    expect(level('Second board', 'Configuration and tasks').getAttribute('aria-checked')).toBe('false');
  });

  it('hides the level control and the categories until a board is exported with tasks', async () => {
    const { user } = mount();
    expect(screen.queryByRole('group', { name: 'Categories to include' })).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: 'Include board Second board' }));
    expect(screen.queryByRole('radiogroup', { name: 'Level for Second board' })).toBeNull();
    await user.click(level('Delivery', 'Configuration and tasks'));
    expect(screen.getByRole('group', { name: 'Categories to include' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Include conversations' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Include attachments' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Include code' })).toBeTruthy();
  });

  it('refuses an empty selection', async () => {
    const { user, mock } = mount();
    await user.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(button('Prepare export').disabled).toBe(true);
    expect(button('Download archive').disabled).toBe(true);
    expect(screen.getByText('Select at least one board to export.')).toBeTruthy();
    expect(mock.prepareTransfer).not.toHaveBeenCalled();
  });

  it('offers no preparation on a host without the transfer methods', () => {
    mount({ withApi: false });
    expect(button('Prepare export').disabled).toBe(true);
  });
});

describe('export dialog preparation', () => {
  it('sends the selection and categories and shows the estimate per category', async () => {
    const { mock, user } = mount();
    await user.click(level('Delivery', 'Configuration and tasks'));
    await user.click(screen.getByRole('checkbox', { name: 'Include code' }));
    await user.click(button('Prepare export'));
    const group = await screen.findByRole('group', { name: 'Estimated size' });
    expect(mock.prepareTransfer).toHaveBeenCalledWith({
      hubId: 'hub-1',
      boards: [{ boardId: 'board-1', level: 'tasks' }, { boardId: 'board-2', level: 'config' }],
      categories: { conversations: true, attachments: true, code: false },
    });
    expect(group.textContent).toContain('Configuration');
    expect(group.textContent).toContain('2.0 KB');
    expect(group.textContent).toContain('3.0 MB');
    expect(group.textContent).toContain('512.0 KB');
    // The code category was turned off after the toggle, so the estimate does not count it.
    expect(within(group).getByText('Code (git branches)').nextElementSibling?.textContent).toBe('Left out');
  });

  it('warns that conversations are unencrypted and requires a confirmation', async () => {
    const { user } = mount();
    await prepareWithTasks(user);
    const warning = screen.getByRole('group', { name: 'Conversations are not encrypted' });
    expect(warning.textContent).toContain('unencrypted');
    expect(button('Download archive').disabled).toBe(true);
    await user.click(within(warning).getByRole('checkbox'));
    expect(button('Download archive').disabled).toBe(false);
  });

  it('needs no conversation warning when conversations are left out', async () => {
    const { user } = mount();
    await user.click(level('Delivery', 'Configuration and tasks'));
    await user.click(screen.getByRole('checkbox', { name: 'Include conversations' }));
    await user.click(button('Prepare export'));
    await screen.findByRole('group', { name: 'Estimated size' });
    expect(screen.queryByRole('group', { name: 'Conversations are not encrypted' })).toBeNull();
    expect(button('Download archive').disabled).toBe(false);
  });

  it('needs no warning for a configuration-only selection and downloads it at once', async () => {
    const { user, files } = mount();
    await user.click(button('Prepare export'));
    await screen.findByRole('group', { name: 'Estimated size' });
    expect(screen.queryByRole('group', { name: 'Conversations are not encrypted' })).toBeNull();
    await user.click(button('Download archive'));
    expect(files.downloads).toHaveLength(1);
  });

  it('lists active tasks with their reasons, blocks the download, and checks again', async () => {
    const active: TransferPrepareResult = prepared({ active: [
      { taskId: 't1', title: 'Alpha task', boardName: 'Delivery', reasons: ['turn', 'job'] },
      { taskId: 't2', title: 'Beta task', boardName: 'Delivery', reasons: ['scripted'] },
    ] });
    const { mock, user } = mount({ prepare: active });
    await prepareWithTasks(user);
    const refusal = screen.getByRole('alert', { name: 'Active tasks block this export' });
    expect(refusal.textContent).toContain('Alpha task');
    expect(refusal.textContent).toContain('running a turn, running a background job');
    expect(refusal.textContent).toContain('running a scripted execution');
    await user.click(screen.getByRole('checkbox', { name: 'Include conversations' }));
    expect(button('Download archive').disabled).toBe(true);
    await user.click(button('Prepare export'));
    await screen.findByRole('alert', { name: 'Active tasks block this export' });
    await user.click(within(screen.getByRole('alert', { name: 'Active tasks block this export' })).getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(mock.prepareTransfer.mock.calls.length).toBeGreaterThanOrEqual(3));
    expect(button('Download archive').disabled).toBe(true);
  });

  it('requires the dirty-checkout confirmation before the download', async () => {
    const { user, files } = mount({ prepare: prepared({ dirty: [{ taskId: 't2', title: 'Beta task', boardName: 'Delivery' }] }) });
    await prepareWithTasks(user);
    const notice = screen.getByRole('group', { name: 'Uncommitted changes stay behind' });
    expect(notice.textContent).toContain('Beta task');
    expect(notice.textContent).toContain('not exported');
    await user.click(within(screen.getByRole('group', { name: 'Conversations are not encrypted' })).getByRole('checkbox'));
    expect(button('Download archive').disabled).toBe(true);
    await user.click(within(notice).getByRole('checkbox'));
    expect(button('Download archive').disabled).toBe(false);
    await user.click(button('Download archive'));
    const url = new URL(files.downloads[0]!.url, 'http://host/');
    const decoded = decodeTransferExportQuery(url.searchParams);
    expect(decoded.ok && decoded.value.confirmDirty).toBe(true);
  });

  it('names omitted plans with the board that prevents them and shows advisories', async () => {
    const { user } = mount({ prepare: prepared({
      omittedPlans: [{ planId: 'plan-1', ownerTitle: 'Release train', missingBoardName: 'Second board' }],
      advisories: [{ boardName: 'Delivery', reason: 'external-script-source', detail: 'Plan reads ./run.sh' }],
    }) });
    await prepareWithTasks(user);
    expect(screen.getByRole('group', { name: 'Plans left out' }).textContent).toContain('Release train');
    expect(screen.getByRole('group', { name: 'Plans left out' }).textContent).toContain('Second board');
    expect(screen.getByRole('group', { name: 'Content the archive cannot carry' }).textContent).toContain('Plan reads ./run.sh');
  });

  it('makes the preparation stale when the selection changes', async () => {
    const { user } = mount();
    await prepareWithTasks(user);
    await user.click(screen.getByRole('checkbox', { name: 'Include board Second board' }));
    expect(screen.getByText(/selection changed since the last check/)).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Estimated size' })).toBeNull();
    expect(button('Download archive').disabled).toBe(true);
  });

  it('reports a refused preparation', async () => {
    const { user } = mount({ prepareFails: { code: 'TRANSFER_EMPTY_SELECTION', message: 'At least one board is required.' } });
    await user.click(button('Prepare export'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('At least one board is required.'));
    expect(button('Download archive').disabled).toBe(true);
  });
});

describe('export dialog download', () => {
  it('starts the download through the port with the encoded selection and follows its progress', async () => {
    // The writing frames repeat so the intermediate state stays on screen long enough to observe.
    const { mock, files, user } = mount({ progress: [
      ...Array.from({ length: 60 }, () => ({ phase: 'writing' as const, done: 1, total: 4 })),
      { phase: 'finished', done: 4, total: 4 },
    ] });
    await prepareWithTasks(user);
    await user.click(within(screen.getByRole('group', { name: 'Conversations are not encrypted' })).getByRole('checkbox'));
    await user.click(button('Download archive'));
    expect(files.downloads).toHaveLength(1);
    expect(files.downloads[0]!.fileName).toBe('kanban-hub-my-hub.zip');
    expect(files.downloads[0]!.url.startsWith('api/kanban/hub-export?')).toBe(true);
    const decoded = decodeTransferExportQuery(new URL(files.downloads[0]!.url, 'http://host/').searchParams);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.value.hubId).toBe('hub-1');
      expect(decoded.value.boards).toEqual([{ boardId: 'board-1', level: 'tasks' }, { boardId: 'board-2', level: 'config' }]);
      expect(decoded.value.categories).toEqual({ conversations: true, attachments: true, code: true });
    }
    await screen.findByText(/Writing the archive/);
    expect(screen.getByLabelText('Export progress')).toBeTruthy();
    await screen.findByText(/The archive was written/);
    expect(mock.transferProgress).toHaveBeenCalledWith({ id: expect.stringMatching(/^export-/) });
  });

  it('shows the failure when the export ends failed', async () => {
    const { user } = mount({ progress: [{ phase: 'failed', done: 2, total: 4, message: 'Task Alpha became active while it was being read.' }] });
    await prepareWithTasks(user);
    await user.click(within(screen.getByRole('group', { name: 'Conversations are not encrypted' })).getByRole('checkbox'));
    await user.click(button('Download archive'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('became active while it was being read'));
  });

  it('drops categories from the query when only configuration is exported', async () => {
    const { files, user } = mount();
    await user.click(button('Prepare export'));
    await screen.findByRole('group', { name: 'Estimated size' });
    await user.click(button('Download archive'));
    const decoded = decodeTransferExportQuery(new URL(files.downloads[0]!.url, 'http://host/').searchParams);
    expect(decoded.ok && decoded.value.categories).toEqual({ conversations: false, attachments: false, code: false });
  });
});
