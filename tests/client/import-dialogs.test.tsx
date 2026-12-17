// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { ImportBoardsDialog } from '../../src/client/settings/boards/import-dialogs.js';
import type { DirectoryPickerPort } from '../../src/client/directory-picker.js';
import { DirectoryPickerProvider } from '../../src/client/services.js';
import type { WorkflowImportEntry, WorkflowImportPlan, WorkflowImportResult } from '../../src/shared/types.js';
import { fakeApi, fixture } from './helpers.js';
import { ARCHIVE_FILE, fakeTransferPort, importConflict, importEntry, importPlan, importResult, projectCandidate, transferApi } from './transfer-support.js';

afterEach(cleanup);

function mount(options: {
  entries?: WorkflowImportEntry[]; plan?: WorkflowImportPlan; result?: WorkflowImportResult; withApi?: boolean; readFails?: unknown;
  chosen?: { name: string; size: number } | null; uploadFailWith?: unknown; picker?: DirectoryPickerPort | null; hold?: Promise<void>;
} = {}) {
  const data = fixture();
  const hub = data.state.hubs[0]!;
  const mock = transferApi(fakeApi(data).api, options.withApi === false ? {} : {
    plan: options.plan ?? importPlan(options.entries ?? [importEntry(), importConflict()]),
    ...(options.result === undefined ? {} : { result: options.result }),
    ...(options.readFails === undefined ? {} : { readFails: options.readFails }),
  });
  const files = fakeTransferPort({ chosen: options.chosen === undefined ? ARCHIVE_FILE : options.chosen, ...(options.uploadFailWith === undefined ? {} : { uploadFailWith: options.uploadFailWith }), ...(options.hold === undefined ? {} : { hold: options.hold }) });
  const user = userEvent.setup();
  let closed = 0;
  render(<DirectoryPickerProvider picker={options.picker ?? null}>
    <ImportBoardsDialog hub={hub} {...(options.withApi === false ? {} : { api: mock.api })} files={files} run={async request => mock.api.command(request)} onClose={() => { closed++; }} />
  </DirectoryPickerProvider>);
  return { mock, files, user, hub, closed: () => closed };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;

async function choose(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /Choose file/ }));
  await screen.findByText(/Exported from/);
}

describe('import dialog reading', () => {
  it('uploads the chosen archive, reads it, and lists every board with its destination', async () => {
    const { user, files, mock } = mount();
    await choose(user);
    expect(files.uploads).toEqual([ARCHIVE_FILE]);
    expect(mock.readTransfer).toHaveBeenCalledWith({ hubId: 'hub-1', uploadId: 'upload-1' });
    expect(screen.getByText('Imported')).toBeTruthy();
    expect(screen.getByText(/Other Hub/)).toBeTruthy();
    expect(screen.getByText('creates a new board')).toBeTruthy();
    expect(screen.getByText('creates a copy as "Delivery (imported)"')).toBeTruthy();
  });

  it('shows the upload progress while the file is moving', async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const { user } = mount({ hold });
    await user.click(screen.getByRole('button', { name: /Choose file/ }));
    const progress = await screen.findByRole('status', { name: 'Upload progress' });
    expect(progress.textContent).toContain('2.0 KB of 2.0 KB');
    expect(screen.getByLabelText('Upload progress bar')).toBeTruthy();
    release();
    await screen.findByText(/Exported from/);
    expect(screen.queryByRole('status', { name: 'Upload progress' })).toBeNull();
  });

  it('shows what a board with tasks brings', async () => {
    const { user } = mount({ entries: [importEntry({ name: 'Tasks board', level: 'tasks', taskCount: 3, conversationCount: 5, branchCount: 2 }), importEntry({ name: 'Config board' })] });
    await choose(user);
    expect(screen.getByText('brings 3 tasks, 5 conversations, 2 branches')).toBeTruthy();
    expect(screen.queryByText(/brings 0/)).toBeNull();
  });

  it('names the plans the archive left out and the schedules it carries', async () => {
    const { user } = mount({ plan: importPlan([importEntry()], { omittedPlans: [{ planId: 'p', ownerTitle: 'Release train', missingBoardName: 'Ops' }], scheduleCount: 2, planCount: 1 }) });
    await choose(user);
    const notice = screen.getByRole('group', { name: 'Plans the archive left out' });
    expect(notice.textContent).toContain('Release train');
    expect(notice.textContent).toContain('Ops');
    expect(screen.getByText(/2 schedules \(imported disabled\) and 1 Coordination Plan/)).toBeTruthy();
  });

  it('shows the previous-format refusal verbatim and keeps the dialog usable', async () => {
    const message = 'This file is a previous workflow export (gzip), which is no longer supported. Export the boards again from the installation that holds them.';
    const { user, mock } = mount({ uploadFailWith: { code: 'TRANSFER_PREVIOUS_FORMAT', message } });
    await user.click(screen.getByRole('button', { name: /Choose file/ }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('TRANSFER_PREVIOUS_FORMAT');
    expect(alert.textContent).toContain(message);
    expect(mock.readTransfer).not.toHaveBeenCalled();
    expect(button(/Choose file/).disabled).toBe(false);
    expect(button('Import').disabled).toBe(true);
  });

  it('reports a read refusal and discards the upload it created', async () => {
    const { user, mock } = mount({ readFails: { code: 'TRANSFER_INVALID_DOCUMENT', message: 'The archive has no manifest.' } });
    await user.click(screen.getByRole('button', { name: /Choose file/ }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('The archive has no manifest.'));
    await waitFor(() => expect(mock.discardTransfer).toHaveBeenCalledWith({ uploadId: 'upload-1' }));
  });

  it('reports a host that cannot read an archive', async () => {
    const { user } = mount({ withApi: false });
    await user.click(screen.getByRole('button', { name: /Choose file/ }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('cannot read'));
  });

  it('does nothing when the file chooser is cancelled', async () => {
    const { user, files } = mount({ chosen: null });
    await user.click(screen.getByRole('button', { name: /Choose file/ }));
    expect(files.uploads).toHaveLength(0);
    expect(screen.getByText('No file chosen.')).toBeTruthy();
  });
});

describe('import dialog board settlements', () => {
  it('applies the shared policy to every conflict', async () => {
    const { user } = mount();
    await choose(user);
    await user.click(screen.getByRole('button', { name: 'Skip' }));
    expect(screen.getByText('is left unchanged')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    expect(screen.getByText('replaces "Delivery"')).toBeTruthy();
  });

  it('lets one conflict be overridden', async () => {
    const { user } = mount();
    await choose(user);
    await user.click(screen.getByRole('button', { name: 'replace Delivery' }));
    expect(screen.getByRole('button', { name: 'replace Delivery' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Custom choice')).toBeTruthy();
  });

  it('blocks applying while a copy name is empty', async () => {
    const { user } = mount();
    await choose(user);
    await user.clear(screen.getByRole('textbox', { name: 'Copy name for Delivery' }));
    expect(screen.getByRole('alert').textContent).toContain('A copy needs a name.');
    expect(button('Import').disabled).toBe(true);
  });

  it('blocks applying while a copy name matches an existing board', async () => {
    const { user } = mount();
    await choose(user);
    const input = screen.getByRole('textbox', { name: 'Copy name for Delivery' });
    await user.clear(input);
    await user.type(input, 'delivery');
    expect(screen.getByRole('alert').textContent).toContain('already exists');
    expect(button('Import').disabled).toBe(true);
  });

  it('blocks applying while two copies share a name', async () => {
    const { user } = mount({ entries: [importConflict({ name: 'Delivery' }), importConflict({ name: 'Review', copyName: 'Review (imported)' })] });
    await choose(user);
    const input = screen.getByRole('textbox', { name: 'Copy name for Review' });
    await user.clear(input);
    await user.type(input, 'Delivery (imported)');
    expect(screen.getAllByRole('alert').some(node => node.textContent?.includes('Another copy'))).toBe(true);
    expect(button('Import').disabled).toBe(true);
  });

  it('names the identities awaiting adoption without blocking the import', async () => {
    const { user } = mount({ entries: [importEntry({ awaitingProjectKeys: ['team-a', 'team-b'] })] });
    await choose(user);
    expect(screen.getByText(/Projects awaiting adoption: team-a, team-b/)).toBeTruthy();
    expect(button('Import').disabled).toBe(false);
  });
});

describe('import dialog project mapping', () => {
  const withProjects = () => importPlan([importEntry({ name: 'Tasks board', level: 'tasks', taskCount: 3 })], { projects: [
    projectCandidate({ key: 'api', name: 'API', taskCount: 1, match: { projectId: 'p1', name: 'API (local)' } }),
    projectCandidate({ key: 'web', name: 'Web', taskCount: 2, scheduleCount: 1 }),
  ] });

  it('links a known project and asks about the unknown one', async () => {
    const { user } = mount({ plan: withProjects() });
    await choose(user);
    const projects = screen.getByRole('region', { name: 'Projects' });
    expect(within(projects).getByLabelText('API is linked').textContent).toContain('Linked to API (local)');
    expect(within(projects).getByRole('button', { name: 'Ignore Web' })).toBeTruthy();
    expect(button('Import').disabled).toBe(true);
    expect(screen.getByText('1 project still need a decision.')).toBeTruthy();
  });

  it('enables Import once the unknown project is ignored and sends the decision', async () => {
    const { user, mock } = mount({ plan: withProjects() });
    await choose(user);
    await user.click(screen.getByRole('button', { name: 'Ignore Web' }));
    expect(screen.getByText('Its tasks and schedules are skipped.')).toBeTruthy();
    expect(button('Import').disabled).toBe(false);
    await user.click(button('Import'));
    await screen.findByText('Import finished.');
    expect(mock.command).toHaveBeenCalledWith({ type: 'hub.transfer.import', hubId: 'hub-1', uploadId: 'upload-1', decisions: [], projects: [{ key: 'web', action: 'ignore' }] });
  });

  it('adopts a project from a typed folder and keeps Import disabled while the path is empty', async () => {
    const { user, mock } = mount({ plan: withProjects() });
    await choose(user);
    await user.click(screen.getByRole('button', { name: 'Adopt Web from a folder' }));
    expect(button('Import').disabled).toBe(true);
    await user.type(screen.getByRole('textbox', { name: 'Folder for Web' }), '/work/web');
    expect(button('Import').disabled).toBe(false);
    await user.click(button('Import'));
    await screen.findByText('Import finished.');
    expect(mock.command).toHaveBeenCalledWith(expect.objectContaining({ projects: [{ key: 'web', action: 'adopt', path: '/work/web' }] }));
  });

  it('fills the folder from the directory picker', async () => {
    const { user } = mount({ plan: withProjects(), picker: { pick: async () => '/picked/web' } });
    await choose(user);
    await user.click(screen.getByRole('button', { name: 'Adopt Web from a folder' }));
    await user.click(screen.getByRole('button', { name: 'Browse a folder for Web' }));
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Folder for Web' }) as HTMLInputElement).value).toBe('/picked/web'));
    expect(button('Import').disabled).toBe(false);
  });

  it('offers no browse action without a picker', async () => {
    const { user } = mount({ plan: withProjects() });
    await choose(user);
    await user.click(screen.getByRole('button', { name: 'Adopt Web from a folder' }));
    expect(screen.queryByRole('button', { name: 'Browse a folder for Web' })).toBeNull();
  });

  it('does not ask about an unmatched project that has nothing to import', async () => {
    const { user } = mount({ plan: importPlan([importEntry()], { projects: [projectCandidate({ taskCount: 0, scheduleCount: 0 })] }) });
    await choose(user);
    expect(button('Import').disabled).toBe(false);
  });
});

describe('import dialog result', () => {
  const result = importResult({
    outcomes: [{ name: 'Imported', status: 'created', boardId: 'board-created' }],
    tasks: [
      { taskId: 't1', title: 'Alpha', boardName: 'Imported', status: 'imported', conversations: 2, branch: { status: 'created', name: 'alpha' }, worktree: true },
      { taskId: 't2', title: 'Beta', boardName: 'Imported', status: 'skipped', reason: 'The task already exists in this Hub.', conversations: 0, worktree: false },
      { taskId: 't3', title: 'Gamma', boardName: 'Imported', status: 'failed', reason: 'A conversation could not be restored.', conversations: 0, worktree: false },
    ],
    schedules: [{ id: 's1', title: 'Morning review', status: 'imported' }, { id: 's2', title: 'Weekly', status: 'skipped', reason: 'Its project was ignored.' }],
    plans: [{ id: 'pl1', title: 'Release train', status: 'skipped', reason: 'A member is missing.' }],
    adoptedProjects: [{ key: 'web', projectId: 'p-new', name: 'Web' }],
  });

  it('lists boards, tasks with reasons and branch outcomes, schedules, plans, and adopted projects', async () => {
    const { user } = mount({ result });
    await choose(user);
    await user.click(button('Import'));
    const view = await screen.findByRole('status', { name: 'Import result' });
    expect(view.textContent).toContain('1 imported, 1 skipped, 1 failed.');
    expect(view.textContent).toContain('The task already exists in this Hub.');
    expect(view.textContent).toContain('A conversation could not be restored.');
    expect(view.textContent).toContain('2 conversations, branch alpha created, worktree created');
    expect(view.textContent).toContain('Morning review');
    expect(view.textContent).toContain('(disabled)');
    expect(view.textContent).toContain('Its project was ignored.');
    expect(view.textContent).toContain('Release train');
    expect(view.textContent).toContain('registered from the chosen folder');
  });

  it('reports the landed boards when the cleanup could not finish', async () => {
    const { user } = mount({ result: importResult({ outcomes: [{ name: 'Imported', status: 'created', boardId: 'b' }], cleanupFailure: { code: 'STORAGE_SAVE_FAILED', message: 'The Hub could not be saved.' } }) });
    await choose(user);
    await user.click(button('Import'));
    await screen.findByText(/Cleaning up the projects nothing names any more did not finish/);
    expect(screen.getByText(/The boards above landed/)).toBeTruthy();
  });

  it('does not offer to apply the same plan twice and does not discard an applied upload', async () => {
    const { user, mock } = mount({ result });
    await choose(user);
    await user.click(button('Import'));
    await screen.findByText('Import finished.');
    // Once applied there is nothing left to apply: the button is gone, not merely disabled, so the plan cannot be offered twice.
    expect(screen.queryByRole('button', { name: 'Import' })).toBeNull();
    expect(mock.command.mock.calls.filter(([input]) => input.type === 'hub.transfer.import')).toHaveLength(1);
    await user.click(button('Close'));
    expect(mock.discardTransfer).not.toHaveBeenCalled();
  });
});

describe('import dialog closing', () => {
  it('discards the upload when the dialog closes without applying', async () => {
    const { user, mock, closed } = mount();
    await choose(user);
    await user.click(button('Close'));
    expect(mock.discardTransfer).toHaveBeenCalledWith({ uploadId: 'upload-1' });
    expect(closed()).toBe(1);
  });

  it('discards the previous upload when another file is chosen', async () => {
    const { user, mock } = mount();
    await choose(user);
    await user.click(screen.getByRole('button', { name: /Choose another file/ }));
    await waitFor(() => expect(mock.readTransfer).toHaveBeenCalledTimes(2));
    expect(mock.discardTransfer).toHaveBeenCalledWith({ uploadId: 'upload-1' });
  });

  it('closes without a discard when nothing was uploaded', async () => {
    const { user, mock } = mount();
    await user.click(button('Close'));
    expect(mock.discardTransfer).not.toHaveBeenCalled();
  });
});
