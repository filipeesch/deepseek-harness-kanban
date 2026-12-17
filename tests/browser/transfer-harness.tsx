import React, { useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AgentPresetProvider } from '../../src/client/agent-preset-context.js';
import type { AgentPresetPortSource } from '../../src/client/agent-preset-port.js';
import { DirectoryPickerProvider } from '../../src/client/services.js';
import { Configuration } from '../../src/client/settings/configuration.js';
import { styles } from '../../src/client/styles/index.js';
import type {
  ClientApi, Command, TransferPrepareResult, TransferProgress, WorkflowImportEntry, WorkflowImportPlan, WorkflowImportResult,
} from '../../src/shared/types.js';
import { createHarnessApi, type TestSnapshot } from './fake-api.js';
import { themeFixture } from './theme-fixture.js';

/**
 * A separate browser entry for the Hub transfer dialogs.
 *
 * The shared harness is built by a fixed script, so this entry is bundled by the
 * transfer spec itself and mounts the real Boards section with a host fake that
 * answers the transfer methods. The upload and the download go to a small HTTP
 * server the spec starts, so the real browser adapter is the code under test.
 */

const query = new URLSearchParams(window.location.search);
const variant = query.get('variant') ?? 'warnings';

const harness = createHarnessApi({});
harness.mutate(state => {
  const hub = state.hubs[0]!;
  hub.boards.push({ ...hub.boards[0]!, id: 'board-ops', name: 'Operations with a long board name that has to wrap inside the dialog' });
  hub.boards.push({ ...hub.boards[0]!, id: 'board-docs', name: 'Documentation' });
});

const prepared = (request: { boards: Array<{ boardId: string; level: string }> }): TransferPrepareResult => ({
  hubId: 'hub',
  boards: request.boards.map(entry => ({ boardId: entry.boardId, name: entry.boardId, level: entry.level as 'config' | 'tasks', taskCount: 3 })),
  active: variant === 'active' ? [
    { taskId: 'short', title: 'Short task', boardName: 'Harness board', reasons: ['turn', 'job'] },
    { taskId: 'other', title: 'Other task with a rather long title that wraps in a narrow dialog', boardName: 'Operations', reasons: ['scripted'] },
  ] : [],
  dirty: variant === 'clean' ? [] : [{ taskId: 'long-1', title: 'Long column task 1', boardName: 'Harness board' }],
  estimate: { configuration: 6 * 1024, tasks: 180 * 1024, conversations: 412 * 1024 * 1024, attachments: 36 * 1024 * 1024, code: 1.4 * 1024 * 1024 * 1024 },
  omittedPlans: variant === 'clean' ? [] : [{ planId: 'plan-1', ownerTitle: 'Release train', missingBoardName: 'Documentation' }],
  advisories: variant === 'clean' ? [] : [{ boardName: 'Harness board', reason: 'external-script-source', detail: 'Stage "build" runs ./scripts/build.sh, which the archive cannot carry.' }],
  fileName: 'kanban-hub-harness-hub.zip',
});

const entry = (overrides: Partial<WorkflowImportEntry>): WorkflowImportEntry => ({
  name: 'Imported', destination: 'create', targetBoardId: null, copyName: null, orphaned: [], realigned: [], awaitingProjectKeys: [],
  blockReason: null, detail: null, externalScriptSources: [], level: 'config', taskCount: 0, conversationCount: 0, branchCount: 0, ...overrides,
});

const plan: WorkflowImportPlan = {
  hubId: 'hub', origin: 'Team Hub', uploadId: 'upload-harness',
  entries: [
    entry({ name: 'Harness board', destination: 'blocked', targetBoardId: 'board', copyName: 'Harness board (imported)', blockReason: 'name-conflict', detail: 'A board with this name already exists in this Hub.', level: 'tasks', taskCount: 12, conversationCount: 31, branchCount: 4 }),
    entry({ name: 'Review flow' }),
    entry({ name: 'Release management for the platform and mobile teams', level: 'tasks', taskCount: 5, conversationCount: 9, branchCount: 0 }),
  ],
  projects: [
    { key: 'api', name: 'API', taskCount: 9, scheduleCount: 1, match: { projectId: 'p', name: 'API (this computer)' } },
    { key: 'web', name: 'Web storefront', taskCount: 6, scheduleCount: 1, match: null },
    { key: 'docs-site', name: 'Documentation site with a long project name', taskCount: 2, scheduleCount: 0, match: null },
  ],
  scheduleCount: 2, planCount: 1,
  omittedPlans: [{ planId: 'plan-2', ownerTitle: 'Quarterly planning', missingBoardName: 'Documentation' }],
};

const result: WorkflowImportResult = {
  hubId: 'hub',
  outcomes: [{ name: 'Harness board', status: 'created', boardId: 'board-new' }, { name: 'Review flow', status: 'created', boardId: 'board-new-2' }],
  tasks: [
    { taskId: 'a1', title: 'Add retry to the importer', boardName: 'Harness board (imported)', status: 'imported', conversations: 3, branch: { status: 'created', name: 'add-retry' }, worktree: true },
    { taskId: 'a2', title: 'Fix the login redirect', boardName: 'Harness board (imported)', status: 'imported', conversations: 1, branch: { status: 'kept', name: 'fix-login', reason: 'the branch exists at another commit' }, worktree: false },
    { taskId: 'a3', title: 'Existing task', boardName: 'Harness board (imported)', status: 'skipped', reason: 'The task already exists in this Hub.', conversations: 0, worktree: false },
    { taskId: 'a4', title: 'Storefront banner', boardName: 'Harness board (imported)', status: 'skipped', reason: 'Its project was ignored.', conversations: 0, worktree: false },
    { taskId: 'a5', title: 'Broken conversation', boardName: 'Harness board (imported)', status: 'failed', reason: 'A conversation could not be restored.', conversations: 0, worktree: false },
  ],
  schedules: [{ id: 's1', title: 'Morning review', status: 'imported' }, { id: 's2', title: 'Storefront digest', status: 'skipped', reason: 'Its project was ignored.' }],
  plans: [{ id: 'pl1', title: 'Release train', status: 'imported' }],
  adoptedProjects: [{ key: 'docs-site', projectId: 'p-docs', name: 'Documentation site with a long project name' }],
};

let progressCalls = 0;
const progress = async (): Promise<TransferProgress | null> => {
  progressCalls += 1;
  return progressCalls < 3 ? { phase: 'writing', done: progressCalls, total: 4 } : { phase: 'finished', done: 4, total: 4 };
};

const api: ClientApi = {
  ...harness.api,
  prepareTransfer: async request => prepared(request),
  readTransfer: async () => plan,
  discardTransfer: async () => {},
  transferProgress: progress,
  command: async (command: Command) => {
    if (command.type !== 'hub.transfer.import') return harness.api.command(command);
    (window as unknown as { __transferCommands?: Command[] }).__transferCommands = [...((window as unknown as { __transferCommands?: Command[] }).__transferCommands ?? []), command];
    return { ...(await harness.api.snapshot()), workflowImport: result };
  },
};

const presetPort = { list: async () => [{ id: 'standard', name: 'Standard', description: 'Balanced coding agent', isDefault: true }], select: async () => ({ ok: true }) };

function ThemeSync() {
  React.useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => document.body.toggleAttribute('data-ds-dark-theme', media.matches);
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, []);
  return null;
}

function App() {
  const [snapshot, setSnapshot] = useState<TestSnapshot>(harness.snapshot());
  const source = useMemo<AgentPresetPortSource>(() => ({ getSnapshot: () => presetPort, subscribe: () => () => {} }), []);
  const run = async (command: Command) => { const next = await api.command(command); setSnapshot(next as TestSnapshot); return next; };
  return <>
    <style>{themeFixture}</style><style>{styles}</style><ThemeSync />
    <div className="dsh-kanban" style={{ height: '100%' }}>
      <DirectoryPickerProvider picker={{ pick: async () => '/work/documentation-site' }}>
        <AgentPresetProvider source={source}>
          <Configuration hub={snapshot.state.hubs[0]!} hubCount={1} settings={snapshot.state.settings} settingsRevision={snapshot.state.settings.revision} run={run} api={api} initial="Boards" onClose={() => {}} />
        </AgentPresetProvider>
      </DirectoryPickerProvider>
    </div>
  </>;
}

createRoot(document.getElementById('root')!).render(<App />);
