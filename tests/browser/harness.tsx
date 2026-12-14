import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BoardView } from '../../src/client/board.js';
import { createBoardPageState, taskPageState } from '../../src/client/page-state.js';
import { openPeek } from '../../src/client/drawer-view.js';
import { styles } from '../../src/client/styles/index.js';
import { Configuration } from '../../src/client/settings/configuration.js';
import { ProjectEditorDialog } from '../../src/client/projects/project-editor-dialog.js';
import { DirectoryPickerProvider } from '../../src/client/services.js';
import { AgentPresetProvider } from '../../src/client/agent-preset-context.js';
import type { AgentPresetPortSource } from '../../src/client/agent-preset-port.js';
import { QuestionForm } from '../../src/questions/QuestionForm.js';
import { TaskCard } from '../../src/client/task-card.js';
import { DecisionDock } from '../../src/client/decision-dock.js';
import { DockStrip } from '../../src/client/dock-seat.js';
import { DecisionWindowController } from '../../src/client/decision-window.js';
import { StageEditorDialog } from '../../src/client/stage/stage-editor-dialog.js';
import { BoardConfigurationOverlay } from '../../src/client/settings/boards/board-overlay.js';
import { AutoRunController } from '../../src/client/auto-run.js';
import { autoModeView } from '../../src/client/auto-mode.js';
import { EMPTY_ATTENTION } from '../../src/shared/types.js';
import { FeedStatus } from '../../src/client/feed-status.js';
import { QuestionDock, type QuestionDockServices } from '../../src/client/question-dock.js';
import { SessionDiagnosis } from '../../src/client/session-diagnosis.js';
import type { BoardState, ClientApi, Column, Command, HubSharingView, HubTask, KanbanSnapshot, QuestionRound, RoundPage, StoredQuestionDraft, Task } from '../../src/shared/types.js';
import { coordinationAutoStartScenario, coordinationCrossBoardScenario, coordinationPendingScenario, coordinationScenario, createHarnessApi, workflowYaml, type TestSnapshot } from './fake-api.js';
import { parseWorkflow } from '../../src/domain/workflow.js';
import { themeFixture } from './theme-fixture.js';
import { ScriptedHandoffNodeView } from '../../src/client/scripted-handoff-node.js';
import { TaskMessageNodeView, TASK_MESSAGE_NODE_KIND } from '../../src/client/task-message-node.js';
import { StageNoticeNodeView, STAGE_NOTICE_NODE_KIND } from '../../src/client/stage-notice-node.js';
import { StageInstructionNodeView, STAGE_CONTEXT_NODE_KIND } from '../../src/client/stage-instruction-node.js';
import type { NativeLocaleSource, NativeSeat, NativeSlotSource } from '../../src/client/native-slot-host.js';
import { MODEL_SELECTION_SLOT } from '../../src/client/native-slot-host.js';
import type { StoredEntry } from '@deepseek-ai/dsh-client-ui-slots';
import { ConversationWorkspace } from '../../src/client/conversations/workspace.js';
import type { SidebarPanelPort, SidebarSessionFace } from '../../src/client/sidebar-panel-port.js';

const scenario = new URLSearchParams(window.location.search).get('scenario') ?? 'board';
const sharingCase = new URLSearchParams(window.location.search).get('sharing');
const flowScenario = scenario === 'flow' || scenario === 'flow-anchored' || scenario === 'flow-orphan' || scenario === 'flow-offgrid' || scenario === 'flow-placed' || scenario === 'flow-crossing' || scenario === 'flow-restricted' || scenario === 'flow-restricted-next' || scenario === 'flow-presence' || scenario === 'flow-refused';
const query = new URLSearchParams(window.location.search);
const themed = query.get('theme') === 'host';
const refuse = query.get('refuse');
const policy = query.get('policy');
const sharingViews: Record<string, HubSharingView> = sharingCase === null ? {} : { hub: harnessSharing(sharingCase) };
const driveCase = query.get('drive') as 'ready' | 'empty' | 'app-missing' | 'unsupported' | 'error' | null;
const sharingAuth = sharingCase?.startsWith('drive') === true && !sharingCase.startsWith('drive-local') ? { status: 'connected' as const, email: 'member@example.test' } : undefined;
const scheduleFixtures = [
  { id: 'schedule', title: 'Morning review', prompt: 'Summarize the pull requests.', cron: '0 9 * * *', timeZone: 'Europe/Lisbon', projectId: 'p', newConversation: true, archiveWhenIdle: true, enabled: true, createdAt: '2026-10-21T00:00:00Z', updatedAt: '2026-10-21T00:00:00Z' },
  { id: 'schedule-2', title: 'Weekly report', prompt: 'Write the weekly report.', cron: '0 0 * * 1', timeZone: 'Europe/Lisbon', projectId: 'p', newConversation: true, archiveWhenIdle: true, enabled: false, createdAt: '2026-10-21T00:01:00Z', updatedAt: '2026-10-21T00:01:00Z' },
];
const scheduleRuntimeFixture = {
  schedule: { running: false, lastRun: { status: 'sent' as const, at: '2026-10-21T09:00:00Z', manual: false, sessionId: 's-schedule' } },
  'schedule-2': { running: false },
};
const presetScenario = scenario === 'board-preset' || scenario === 'board-preset-notice';
/** Long native titles for the drawer-tab strip, so overflow and the scroller are exercised. */
const DRAWER_TAB_TITLES: Record<string, string> = {
  's-long-0': 'Main — investigate the flaky filter regression in the narrow drawer',
  's-long-1': 'Code Review — verify the conversation tab strip under load',
  's-long-2': 'UX Designer — refine the running ring against the approved prototype',
  's-long-3': 'Agent 4 — reconcile the recorded transition with the current board',
  's-long-closed': 'Closed — a conversation that is no longer open',
};
const drawerTabTitles = { title: (sessionId: string) => DRAWER_TAB_TITLES[sessionId], rename: async () => {} };
const presetOptions = presetScenario ? { boardPreset: 'standard', ...(scenario === 'board-preset-notice' ? { conversationPreset: { requested: 'standard', applied: false as const, reason: 'unavailable' as const } } : {}) } : {};
const boardModel = scenario === 'board-model' || scenario === 'board-model-no-seat'
  ? { model: query.get('route') === 'stale'
    ? { provider: 'deepseek', model: 'retired', reasoningEffort: 'high' }
    : { provider: 'deepseek', model: 'reason', reasoningEffort: 'high' } }
  : scenario === 'board-model-notice'
    ? {
      model: { provider: 'deepseek', model: 'reason', reasoningEffort: 'high' },
      fallback: { requested: { provider: 'deepseek', model: 'reason', reasoningEffort: 'high' }, applied: false as const, reason: 'unavailable' as const, inUse: { provider: 'deepseek', model: 'chat' } },
    }
    : undefined;
const observationScenario = scenario === 'session-diagnosis';
const coordinationKind = scenario === 'coordination' || scenario === 'coordination-workflow' || scenario === 'coordination-board' || scenario === 'coordination-holds'
  ? 'active' as const
  : scenario === 'coordination-draft' ? 'draft' as const : scenario === 'coordination-stopped' ? 'stopped' as const : undefined;
const coordinationFixture = scenario === 'coordination-pending'
  ? coordinationPendingScenario()
  : scenario === 'coordination-auto-start' ? coordinationAutoStartScenario()
  : scenario === 'coordination-cross-board' ? coordinationCrossBoardScenario()
    : scenario === 'coordination-holds' ? coordinationScenario('active', { scriptedHold: true })
      : coordinationKind === undefined ? undefined : coordinationScenario(coordinationKind);
const recoveredScenario = query.get('recovered') === '1';
const harness = createHarnessApi({ ...(observationScenario && !recoveredScenario ? { conversationObservations: { 's-long-0': { state: 'unreadable' as const, cause: 'stored session failed validation: PTC dispatch repeats subCallId' }, 's-short': { state: 'missing' as const, cause: 'the stored log no longer exists' } } } : {}), ...presetOptions, ...(scenario === 'scripted' ? { scripted: (query.get('phase') ?? 'active') as import('../../src/shared/scripted.js').ScriptedPhase, ...(query.get('delivery') === 'failed' ? { scriptedDelivery: 'failed' as const } : {}), ...(query.get('refusal') === 'parameters' ? { scriptedRefusal: true } : {}), ...(query.get('params') === 'many' ? { scriptedManyParameters: true } : {}), ...(query.get('failure') === 'infrastructure' ? { scriptedFailure: 'infrastructure' as const } : {}), ...(query.get('failure') === 'diagnostic' ? { scriptedFailure: 'diagnostic' as const } : {}), ...(query.get('hold') === 'job' ? { scriptedHold: 'job' as const } : query.get('hold') === 'pending' ? { scriptedHold: 'pending' as const } : {}) } : {}), idle: scenario === 'stage-idle', history: scenario === 'history' ? 'short' : scenario === 'history-long' ? 'long' : undefined, ...(coordinationFixture === undefined ? {} : { coordination: coordinationFixture }),
  // A held card can also carry an independent conversation diagnosis; the two
  // signals stay separate lines and never replace one another.
  ...(scenario === 'coordination-holds' ? { conversationObservations: { 's-coord-b': { state: 'unreadable' as const, cause: 'stored session failed validation: PTC dispatch repeats subCallId' } } } : {}), taskFiles: scenario === 'task-files' || scenario === 'task-files-themed', ...(policy === 'always' || policy === 'never' || policy === 'ask' ? { projectPolicy: policy } : {}), ...(boardModel === undefined ? {} : { boardModel }), ...(scenario === 'board-mcp' ? { mcpServers: ['atlassian', 'trino'] } : {}), ...(scenario === 'board-transfer' ? { transfer: { exportResult: { archive: 'AAEC', fileName: 'kanban-workflows-harness-hub-2026-10-21.json.gz', boardCount: 2, advisories: [] }, importPlan: { hubId: 'hub', origin: 'Team Hub', entries: [{ name: 'Harness board', destination: 'blocked' as const, targetBoardId: 'board', copyName: 'Harness board (imported)', orphaned: [], realigned: [], awaitingProjectKeys: [], blockReason: 'name-conflict' as const, detail: 'A board with this name already exists in this Hub.', externalScriptSources: [] }, { name: 'Review flow', destination: 'create' as const, targetBoardId: null, copyName: null, orphaned: [], realigned: [], awaitingProjectKeys: [], blockReason: null, detail: null, externalScriptSources: [] }] } } } : {}), ...(scenario === 'schedules' ? { schedules: scheduleFixtures, scheduleRuntime: scheduleRuntimeFixture } : {}), ...(scenario === 'drawer-tabs' ? { drawerTabs: true } : {}), recorded: scenario === 'routed', staleRoute: scenario === 'stale-route', attention: scenario === 'activity' || scenario === 'appearance' || scenario === 'hubs' || scenario === 'project-relocation' || scenario === 'flow-presence' || scenario === 'presence',
  presence: scenario === 'presence', boardDeletionFixtures: scenario === 'board', appearanceFixtures: scenario === 'appearance', hubs: scenario === 'hubs' ? 2 : 1, initialInstruction: scenario === 'create', restricted: scenario === 'move' || scenario === 'prepare-restricted' || scenario === 'flow-restricted', ...(scenario === 'restricted-next' || scenario === 'flow-restricted-next' ? { restrictedNext: true } : {}), persist: scenario === 'board' || scenario === 'relocation-board', pending: scenario === 'appearance', auto: scenario === 'auto' || scenario === 'agent-pause', declared: scenario === 'declared' || scenario === 'declared-failed', declaredFailed: scenario === 'declared-failed', ...(scenario === 'agent-pause' ? { agentPause: true } : {}), detect: scenario === 'project-editor' || scenario === 'project-relocation' ? 'git' : 'folder', notes: scenario === 'notes', sharing: sharingViews, ...(driveCase === null ? {} : { drive: driveCase }), shareFailure: sharingCase === 'share-fail', shareRefusal: sharingCase === 'refuse-error', folderRefusal: refuse === 'folder', ...(scenario === 'prepare' ? { prepare: 'plain' as const } : scenario === 'prepare-restricted' ? { prepare: 'restricted' as const } : {}), ...(scenario === 'retained' ? { retained: [{ path: '/worktrees/gone', projectId: 'p', taskTitle: 'Moved repo', reason: 'unresolved' as const }] } : scenario === 'retained-many' ? { retained: [{ path: '/worktrees/gone', projectId: 'p', taskTitle: 'Moved repo', reason: 'unresolved' as const }, { path: '/worktrees/plain', projectId: 'p', taskTitle: 'Plain task', reason: 'folder' as const }] } : scenario === 'retained-external' ? { retained: [{ path: '/worktrees/team/attached', projectId: 'p', taskTitle: 'Attached task', reason: 'external' as const }] } : {}), ...(scenario === 'relocation-list' ? { relocation: ['waiting', 'failed', 'waiting'] as Array<'waiting' | 'failed' | null> } : scenario === 'relocation-board' ? { relocation: ['waiting', 'failed'] as Array<'waiting' | 'failed' | null> } : {}), ...(scenario === 'relocation-list' ? { extraProject: true } : {}), ...(scenario === 'flow-refused' ? { stageUpdateFailure: true } : {}), ...(scenario === 'project-adoption' ? { projectAdoption: true } : {}) });

function harnessSharing(kind: string): HubSharingView {
  const view: HubSharingView = {
    status: 'published', provider: 'git', providerLabel: 'Git repository', supportsFiles: true, address: 'https://example.test/team.git', intervalMinutes: 5, lastCheckedAt: '2026-10-21T00:05:00Z',
    drafts: 0, updates: 0, conflicts: 0, syncing: false,
    boards: [{ boardId: 'board', key: 'harness-board', name: 'Harness board', state: 'in-sync', bound: true, draft: false }],
    incoming: [], pendingRemovals: [], removed: [], blockers: [],
  };
  const draftBoard = { ...view.boards[0]!, state: 'draft' as const, draft: true, detail: { changes: [{ kind: 'stage.field-changed' as const, stage: 'explore', field: 'name' }, { kind: 'board.renamed' as const, name: 'Renamed board' }] } };
  if (kind === 'draft') return { ...view, drafts: 1, boards: [draftBoard] };
  if (kind === 'draft-other') return { ...view, drafts: 1, boards: [view.boards[0]!, { ...draftBoard, boardId: 'other', key: 'other-board', name: 'Other board' }] };
  if (kind === 'draft-preset') return { ...view, drafts: 1, boards: [{ ...view.boards[0]!, state: 'draft' as const, draft: true, detail: { changes: [{ kind: 'board.preset-changed' as const, mode: 'operator' as const }] } }] };
  if (kind === 'updates') return { ...view, status: 'updates-available', updates: 1, boards: [{ ...view.boards[0]!, state: 'updates-available', updates: 2, detail: { changes: [{ kind: 'stage.id-changed', from: 'explore', to: 'discover' }] } }], incoming: [{ key: 'team-board', name: 'Team board' }] };
  if (kind === 'update-required') return { ...view, status: 'needs-review', conflicts: 1, blockers: [{ code: 'SHARING_DOCUMENT_VERSION_UNSUPPORTED', message: 'This team storage was written by a newer plugin version. Update dsh-kanban to read or publish it.' }], boards: [{ ...view.boards[0]!, state: 'update-required' }] };
  // One board of an otherwise readable storage was written by a newer peer.
  if (kind === 'update-required-board') return { ...view, status: 'needs-review', conflicts: 1, boards: [{ ...view.boards[0]!, state: 'update-required' }] };
  if (kind === 'review') return { ...view, status: 'needs-review', conflicts: 1, boards: [{ ...view.boards[0]!, state: 'needs-review', detail: { changes: [{ kind: 'stage.id-changed', from: 'explore', to: 'discover' }], local: workflowYaml(), team: workflowYaml(true), localName: 'Harness board', teamName: 'Team board' } }] };
  if (kind === 'orphan') return { ...view, boards: [{ ...view.boards[0]!, state: 'orphan' }] };
  if (kind === 'pending-orphan') return { ...view, status: 'updates-available', updates: 1, boards: [{ ...view.boards[0]!, state: 'orphan', updates: 1 }] };
  if (kind === 'collision') return { ...view, status: 'needs-review', conflicts: 1, boards: [{ boardId: 'board', name: 'Harness board', state: 'needs-review', bound: false, draft: false }] };
  if (kind === 'mixed') return { ...view, status: 'updates-available', updates: 1, drafts: 1, boards: [draftBoard], incoming: [{ key: 'team-board', name: 'Team board' }] };
  if (kind === 'removed') return { ...view, removed: [{ boardId: 'old-board', key: 'old-board', name: 'Old board' }] };
  if (kind === 'unavailable') return { ...view, status: 'unavailable', error: { code: 'SHARING_UNREACHABLE', message: 'The team repository could not be reached.' } };
  if (kind === 'preview') return { ...view, status: 'preview', preview: { publishedBoards: 2, localBoards: 1 }, previewBoards: [{ key: 'harness-board', name: 'Harness board' }, { key: 'team-board', name: 'Team board' }], boards: [{ ...view.boards[0]!, state: 'draft', draft: true }], incoming: [{ key: 'team-board', name: 'Team board' }] };
  if (kind.startsWith('drive-local')) {
    const local = { ...view, provider: 'google-drive-local' as const, providerLabel: 'Google Drive Local', address: 'member@example.test / Projetos', intervalMinutes: 1, lastSyncedAt: '2026-10-21T00:05:00Z' };
    if (kind === 'drive-local-unavailable') return { ...local, status: 'unavailable', error: { code: 'SHARING_DRIVE_MOUNT_UNAVAILABLE', message: 'The Google Drive location is no longer mounted on this machine.' } };
    if (kind === 'drive-local-review') return { ...local, status: 'needs-review', conflicts: 1, blockers: [{ code: 'SHARING_CONFLICT_COPY', message: 'Another copy of the team configuration is in this folder: kanban-hub (1).yaml. Review the copies before synchronizing.' }], boards: [{ ...local.boards[0]!, state: 'needs-review' }] };
    return local;
  }
  if (kind.startsWith('drive')) {
    const drive = { ...view, provider: 'google-drive' as const, providerLabel: 'Google Drive', supportsFiles: false, address: 'Team drive / Hub', authorization: 'connected' as const, lastSyncedAt: '2026-10-21T00:05:00Z' };
    if (kind === 'drive-preview') return { ...drive, status: 'preview', preview: { publishedBoards: 2, localBoards: 1 }, previewBoards: [{ key: 'harness-board', name: 'Harness board' }, { key: 'team-board', name: 'Team board' }], boards: [{ ...drive.boards[0]!, state: 'draft', draft: true }], incoming: [{ key: 'team-board', name: 'Team board' }] };
    if (kind === 'drive-review') return { ...drive, status: 'needs-review', conflicts: 1, boards: [{ ...drive.boards[0]!, state: 'needs-review', detail: { changes: [{ kind: 'stage.id-changed', from: 'explore', to: 'discover' }], local: workflowYaml(), team: workflowYaml(true), localName: 'Harness board', teamName: 'Team board' } }] };
    return drive;
  }
  if (kind.startsWith('folder')) {
    const folder = { ...view, provider: 'local-folder' as const, providerLabel: 'Local folder', address: '~/.dsh-kanban/hub', intervalMinutes: 1, lastSyncedAt: '2026-10-21T00:05:00Z' };
    if (kind === 'folder-preview') return { ...folder, status: 'preview', preview: { publishedBoards: 2, localBoards: 1 }, previewBoards: [{ key: 'harness-board', name: 'Harness board' }, { key: 'team-board', name: 'Team board' }], boards: [{ ...folder.boards[0]!, state: 'draft', draft: true }], incoming: [{ key: 'team-board', name: 'Team board' }] };
    if (kind === 'folder-review') return { ...folder, status: 'needs-review', blockers: [{ code: 'SHARING_CONFLICT_COPY', message: 'Another copy of the team configuration is in this folder: kanban-hub (1).yaml. Review the copies before synchronizing.' }] };
    return folder;
  }
  if (kind === 'unavailable-conflict') return { ...view, status: 'unavailable', conflicts: 1, error: { code: 'SHARING_UNREACHABLE', message: 'The team repository could not be reached.' }, boards: [{ ...view.boards[0]!, state: 'needs-review', detail: { changes: [], local: workflowYaml(), team: workflowYaml(true), localName: 'Harness board', teamName: 'Team board' } }] };
  if (kind === 'unavailable-folder-review') {
    return { ...view, provider: 'local-folder' as const, providerLabel: 'Local folder', address: '~/.dsh-kanban/hub', intervalMinutes: 1, status: 'unavailable', error: { code: 'SHARING_FOLDER_MISSING', message: 'The selected folder is not accessible.' }, blockers: [{ code: 'SHARING_CONFLICT_COPY', message: 'Another copy of the team configuration is in this folder: kanban-hub (1).yaml. Review the copies before synchronizing.' }] };
  }
  if (kind === 'refuse-error') return { ...view, status: 'updates-available', updates: 1 };
  return view;
}
(window as unknown as { __harness: unknown }).__harness = { commands: harness.commands, snapshot: harness.snapshot, sharingCommands: harness.sharingCommands, mutate: harness.mutate };
if (presetScenario) {
  // The preset scenarios open a task without a conversation, so the cards are presented.
  harness.mutate(state => {
    const task = state.hubs[0]!.tasks.find(value => value.id === 'short');
    if (task) { task.sessionIds = []; task.closedSessionIds = []; task.worktreeDismissed = true; }
  });
}
if (scenario === 'coordination-workflow') {
  // The diagram is the presentation under test, so the board opens on it without
  // storing a preference the browser would have to carry between runs.
  harness.mutate(state => {
    const board = state.hubs[0]!.boards[0]!;
    board.workflowYaml = 'default_view: workflow' + String.fromCharCode(10) + board.workflowYaml;
    board.workflow = parseWorkflow(board.workflowYaml);
  });
}
if (flowScenario) {
  harness.mutate(state => {
    const board = state.hubs[0]!.boards[0]!;
    // The anchored scenario stores one connection layout, so a reload presents it.
    const anchored = scenario === 'flow-anchored'
      ? 'connections:' + String.fromCharCode(10) + '  - from: explore' + String.fromCharCode(10) + '    to: propose' + String.fromCharCode(10) + '    source: {side: top, at: 2}' + String.fromCharCode(10)
      : scenario === 'flow-orphan'
        ? 'connections:' + String.fromCharCode(10) + '  - from: explore' + String.fromCharCode(10) + '    to: apply' + String.fromCharCode(10) + '    source: {side: top, at: 0}' + String.fromCharCode(10)
        : '';
    // The off-grid scenario stores a placement that is not on the snapping lattice.
    const positioned = scenario === 'flow-offgrid'
      ? board.workflowYaml.replace('  - id: explore', '  - id: explore' + String.fromCharCode(10) + '    position: {x: 13, y: 7}')
      : scenario === 'flow-placed'
        ? board.workflowYaml
          .replace('  - id: explore', '  - id: explore' + String.fromCharCode(10) + '    position: {x: 0, y: 0}')
          .replace('  - id: propose', '  - id: propose' + String.fromCharCode(10) + '    position: {x: 400, y: 200}')
          .replace('  - id: apply', '  - id: apply' + String.fromCharCode(10) + '    position: {x: 800, y: 300}')
        // A third stage sits between the two connected stages, so the automatic
        // route crosses its region and the selected copy must paint above it.
        : scenario === 'flow-crossing'
          ? board.workflowYaml
            .replace('  - id: explore', '  - id: explore' + String.fromCharCode(10) + '    position: {x: 0, y: 0}')
            .replace('  - id: propose', '  - id: propose' + String.fromCharCode(10) + '    position: {x: 800, y: 0}')
            .replace('  - id: apply', '  - id: apply' + String.fromCharCode(10) + '    position: {x: 300, y: 0}')
          : board.workflowYaml;
    board.workflowYaml = 'default_view: workflow' + String.fromCharCode(10) + positioned + anchored;
    board.workflow = parseWorkflow(board.workflowYaml);
  });
}

/** The drawer creates a conversation from a preset card, so the notice scenario supplies a host roster. */
const harnessPresetPort = { list: async () => [{ id: 'standard', name: 'Standard', description: 'Balanced coding agent', isDefault: true }, { id: 'ptc', name: 'PTC', description: 'Plan, test, and check' }], select: async () => ({ ok: true }) };

/**
 * A stand-in for DSH's native selector: the same shape the real component presents — a
 * trigger that states the current route and opens a menu — so the adapter's face, its
 * locked state, and the screenshots of the surrounding layout stay faithful.
 */
function StubModelSeat(props: Record<string, unknown>) {
  const directory = props.directory as { getSnapshot(): { current: { provider: string; model: string; reasoningEffort?: string } | null; status: string; error: string | null } };
  const state = directory.getSnapshot();
  const select = props.select as (value: unknown) => Promise<unknown>;
  const locked = props.locked === true;
  const [open, setOpen] = useState(false);
  const route = state.current === null ? 'Default model' : state.current.provider + ' · ' + state.current.model + (state.current.reasoningEffort === undefined ? '' : ' · ' + state.current.reasoningEffort);
  const choose = (value: unknown) => { setOpen(false); void select(value); };
  return <div className="kb-stub-model-select" data-stub-model-seat="" data-locked={locked ? 'true' : 'false'}>
    <button type="button" className="kb-stub-model-trigger" aria-label="Choose conversation model" aria-haspopup="menu" aria-expanded={open} disabled={locked} onClick={() => setOpen(value => !value)}>
      <span data-stub-current>{route}</span><span aria-hidden="true">▾</span>
    </button>
    {open && <div className="kb-stub-model-menu" role="menu" aria-label="Model routes">
      <button type="button" role="menuitem" onClick={() => choose({ provider: 'deepseek', model: 'chat' })}>Choose Chat</button>
      <button type="button" role="menuitem" onClick={() => choose({ provider: 'deepseek', model: 'reason', reasoningEffort: 'high' })}>Choose Reason high</button>
    </div>}
  </div>;
}
const stubSeatEntry = { component: StubModelSeat, options: { id: 'model' }, locale: 'model', inject: () => ({}) } as unknown as StoredEntry;
function stubNativeSeat(): NativeSeat {
  const locale: NativeLocaleSource = { bind: () => key => key, getSnapshot: () => ({ revision: 0 }), subscribe: () => () => {} };
  const slots: NativeSlotSource = { entriesOfSlot: key => key === MODEL_SELECTION_SLOT ? [stubSeatEntry] : [], subscribe: () => () => {} };
  return { slots, locale };
}

function BoardModelNoticeScenario() {
  // One stored snapshot: a fresh object per read would spin React's store.
  const source = useMemo<AgentPresetPortSource>(() => ({ getSnapshot: () => harnessPresetPort, subscribe: () => () => {} }), []);
  return <AgentPresetProvider source={source}><div className="dsh-kanban" style={{ height: '100%' }}><BoardView api={harness.api} renderConversation={id => <div data-native={id} />} /></div></AgentPresetProvider>;
}

function WorkflowScenario({ seat }: { seat?: NativeSeat }) {
  const [snapshot, setSnapshot] = useState<TestSnapshot>(harness.snapshot());
  const [open, setOpen] = useState(true);
  const source = useMemo<AgentPresetPortSource>(() => ({ getSnapshot: () => harnessPresetPort, subscribe: () => () => {} }), []);
  const run = async (command: Command) => { const next = await harness.api.command(command); setSnapshot(next as TestSnapshot); return next; };
  if (!open) return <p role="status">Configuration closed.</p>;
  return <AgentPresetProvider source={source}><Configuration hub={snapshot.state.hubs[0]!} hubCount={1} settings={snapshot.state.settings} settingsRevision={snapshot.state.settings.revision} run={run} api={harness.api} {...(sharingViews.hub === undefined ? {} : { sharing: sharingViews.hub })} {...(seat === undefined ? {} : { nativeSeat: seat })} initial="Boards" onClose={() => setOpen(false)} /></AgentPresetProvider>;
}


/** The configuration dialog opened on Projects, where received identities are managed. */
function ProjectAdoptionScenario() {
  const [snapshot, setSnapshot] = useState<TestSnapshot>(harness.snapshot());
  const run = async (command: Command) => { const next = await harness.api.command(command); setSnapshot(next as TestSnapshot); return next; };
  return <Configuration hub={snapshot.state.hubs[0]!} hubCount={1} settings={snapshot.state.settings} settingsRevision={snapshot.state.settings.revision} run={run} api={harness.api} initial="Projects" onClose={() => {}} />;
}

function PublishingScenario({ auth }: { auth?: { status: 'connected'; email: string } }) {
  const [snapshot, setSnapshot] = useState<TestSnapshot>(harness.snapshot());
  const [sharing, setSharing] = useState<HubSharingView | undefined>(sharingViews.hub);
  const run = async (command: Command) => { const next = await harness.api.command(command); setSnapshot(next as TestSnapshot); return next; };
  // The fake host models connect and change-location outcomes; mirror them into
  // the rendered surface so the preview and connected states are exercised.
  const api: ClientApi = {
    ...harness.api,
    sharing: async command => {
      const next = await harness.api.sharing(command);
      setSnapshot(next as TestSnapshot);
      setSharing(next.sharing.hub);
      return next;
    },
  };
  return <Configuration hub={snapshot.state.hubs[0]!} hubCount={1} settings={snapshot.state.settings} settingsRevision={snapshot.state.settings.revision} run={run} api={api} {...(sharing === undefined ? {} : { sharing })} {...(auth === undefined ? {} : { sharingAuth: auth })} initial="Team Settings" onClose={() => {}} />;
}

function RelocationEditorScenario() {
  const [snapshot, setSnapshot] = useState<TestSnapshot>(harness.snapshot());
  const [sent, setSent] = useState('');
  const hub = snapshot.state.hubs[0]!;
  const project = hub.projects[0]!;
  const run = async (command: Command) => {
    setSent(command.type + (command.type === 'project.relocate' ? ':' + command.project.projectPath : ''));
    const next = await harness.api.command(command);
    setSnapshot(next as TestSnapshot);
    return next;
  };
  return <DirectoryPickerProvider picker={{ pick: async () => '/moved/repo' }}>
    <ProjectEditorDialog
      api={harness.api}
      project={project}
      tasks={hub.tasks}
      expectedRevision={hub.revision}
      isConversationActive={sessionId => (snapshot.conversationAttention?.[sessionId]?.running ?? false)}
      run={run}
      onClose={() => {}}
      onSaved={() => {}}
    />
    <p role="status" data-sent={sent}>{sent}</p>
  </DirectoryPickerProvider>;
}

function SchedulesScenario() {
  const [snapshot, setSnapshot] = useState<TestSnapshot>(harness.snapshot());
  const [opened, setOpened] = useState('');
  const hub = snapshot.state.hubs[0]!;
  const run = async (command: Command) => { const next = await harness.api.command(command); setSnapshot(next as TestSnapshot); return next; };
  return <div className="dsh-kanban" style={{ height: '100%' }}>
    <Configuration
      hub={hub}
      hubCount={1}
      settings={snapshot.state.settings}
      settingsRevision={snapshot.state.settings.revision}
      run={run}
      api={harness.api}
      scheduleRuntime={snapshot.scheduleRuntime?.[hub.id]}
      onOpenSession={sessionId => setOpened(sessionId)}
      nativeSeat={stubNativeSeat()}
      initial="Schedules"
      onClose={() => {}}
    />
    <p role="status" data-opened={opened}>{opened}</p>
  </div>;
}

function RelocationListScenario() {
  const [snapshot, setSnapshot] = useState<TestSnapshot>(harness.snapshot());
  const hub = snapshot.state.hubs[0]!;
  const run = async (command: Command) => { const next = await harness.api.command(command); setSnapshot(next as TestSnapshot); return next; };
  return <div className="dsh-kanban" style={{ height: '100%' }}>
    <Configuration
      hub={hub}
      hubCount={1}
      settingsRevision={1}
      run={run}
      api={harness.api}
      conversationAttention={snapshot.conversationAttention}
      initial="Projects"
      onClose={() => {}}
    />
  </div>;
}

function ProjectEditorScenario() {
  const [, setSnapshot] = useState<TestSnapshot>(harness.snapshot());
  const run = async (command: Command) => { const next = await harness.api.command(command); setSnapshot(next as TestSnapshot); return next; };
  return <DirectoryPickerProvider picker={{ pick: async () => '/repo/apps/web' }}><ProjectEditorDialog api={harness.api} run={run} onClose={() => {}} onSaved={() => {}} /></DirectoryPickerProvider>;
}

function TaskMessageScenario() {
  const messageText = 'Message from task "Prepare release" (task-1) in Hub "Product Hub" on board "Delivery".\nTo reply, use send_task_message with task_id "task-1" and agent "main", and only when this message asks for a reply or the user asks you to.\n\nPlease reply with the deployment window.';
  const node = {
    key: 'task-message', kind: TASK_MESSAGE_NODE_KIND, id: 'message-1', target: 'chat', anchorSeq: 1,
    location: { kind: 'unresolved' }, visibility: 'visible', groupTree: 'turn',
    data: {
      seq: 1, time: 1, content: [{ type: 'text', text: messageText }],
      source: { kind: 'task-message', form: 'notice', summary: 'Task message from Prepare release' },
      producer: { role: 'inject', label: 'task-message' }, form: 'notice',
    },
  } as never;
  // A minimal stand-in for the host's native context row, so the screenshot shows
  // the delegated disclosure chrome rather than only the inline fallback.
  function NativeRow(props: Record<string, unknown>) {
    const data = (props.node as { data: { content: readonly { type: string; text?: string }[]; source: { summary?: string } } }).data;
    const text = data.content.flatMap(block => block.type === 'text' && block.text !== undefined ? [block.text] : []).join(String.fromCharCode(10));
    return <details className="kb-native-context"><summary>{data.source.summary}</summary><pre style={{ margin: 0, padding: '0 10px 10px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', font: 'inherit' }}>{text}</pre></details>;
  }
  const fallback = query.get('fallback') === '1';
  const slots = {
    entriesOfSlot: () => fallback ? [] : [{ component: NativeRow, options: { key: 'context' } }],
    subscribe: () => () => {},
  } as unknown as NativeSlotSource;
  return <div className="dsh-kanban" style={{ padding: 24, maxWidth: 760 }}>
    <TaskMessageNodeView node={node} t={((key: string) => key) as never} slots={slots} />
  </div>;
}

function StageNoticeScenario() {
  // The spec renders the real notice text and passes it in, so the screenshot shows what a conversation receives.
  const noticeText = query.get('text') ?? 'Stage notice: the task is now in the Review stage.';
  const node = {
    key: 'stage-notice', kind: STAGE_NOTICE_NODE_KIND, id: 'notice-1', target: 'chat', anchorSeq: 1,
    location: { kind: 'unresolved' }, visibility: 'visible', groupTree: 'turn',
    data: {
      seq: 1, time: 1, content: [{ type: 'text', text: noticeText }],
      source: { kind: 'stage-notice', form: 'notice', summary: 'Stage: Review', entryId: 'entry-2', columnId: 'review' },
      producer: { role: 'inject', label: 'stage-notice' }, form: 'notice',
    },
  } as never;
  // A minimal stand-in for the host's native context row, so the screenshot shows
  // the delegated disclosure chrome rather than only the inline fallback.
  function NativeRow(props: Record<string, unknown>) {
    const data = (props.node as { data: { content: readonly { type: string; text?: string }[]; source: { summary?: string } } }).data;
    const text = data.content.flatMap(block => block.type === 'text' && block.text !== undefined ? [block.text] : []).join(String.fromCharCode(10));
    return <details className="kb-native-context"><summary>{data.source.summary}</summary><pre style={{ margin: 0, padding: '0 10px 10px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', font: 'inherit' }}>{text}</pre></details>;
  }
  const fallback = query.get('fallback') === '1';
  const slots = {
    entriesOfSlot: () => fallback ? [] : [{ component: NativeRow, options: { key: 'context' } }],
    subscribe: () => () => {},
  } as unknown as NativeSlotSource;
  return <div className="dsh-kanban" style={{ padding: 24, maxWidth: 760 }}>
    <StageNoticeNodeView node={node} t={((key: string) => key) as never} slots={slots} />
  </div>;
}

/** A stage instruction row beside a stage notice row, the way a conversation shows a move that was announced and then run. */
function StageRowsScenario() {
  const row = (kind: string, id: string, sourceKind: string, summary: string, text: string) => ({
    key: id, kind, id, target: 'chat', anchorSeq: 1, location: { kind: 'unresolved' }, visibility: 'visible', groupTree: 'turn',
    data: { seq: 1, time: 1, content: [{ type: 'text', text }], source: { kind: sourceKind, form: 'notice', summary }, producer: { role: 'inject', label: sourceKind }, form: 'notice' },
  }) as never;
  const notice = row(STAGE_NOTICE_NODE_KIND, 'notice-1', 'stage-notice', 'Stage: Review', query.get('notice') ?? 'Stage notice: the task moved to the Review stage.');
  const instruction = row(STAGE_CONTEXT_NODE_KIND, 'instruction-1', 'stage-instruction', 'Stage: Review - next: Archive', query.get('instruction') ?? 'Stage orientation (facts from the active workflow):\nReview it.');
  function NativeRow(props: Record<string, unknown>) {
    const data = (props.node as { data: { content: readonly { type: string; text?: string }[]; source: { summary?: string } } }).data;
    const text = data.content.flatMap(block => block.type === 'text' && block.text !== undefined ? [block.text] : []).join(String.fromCharCode(10));
    return <details className="kb-native-context"><summary>{data.source.summary}</summary><pre style={{ margin: 0, padding: '0 10px 10px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', font: 'inherit' }}>{text}</pre></details>;
  }
  const fallback = query.get('fallback') === '1';
  const slots = { entriesOfSlot: () => fallback ? [] : [{ component: NativeRow, options: { key: 'context' } }], subscribe: () => () => {} } as unknown as NativeSlotSource;
  const t = ((key: string) => key) as never;
  return <div className="dsh-kanban" style={{ padding: 24, maxWidth: 760 }}>
    <StageNoticeNodeView node={notice} t={t} slots={slots} />
    <StageInstructionNodeView node={instruction} t={t} slots={slots} />
  </div>;
}

/**
 * Deterministic explanation fixtures for the scroll lane. The long one is far taller
 * than any docked body, so the body overflows at every captured size, and it keeps
 * Markdown structure (a heading, paragraphs, a list, and emphasis) so the rendered
 * height is the renderer's own.
 */
const LONG_CONTEXT = [
  '## What is being decided',
  '',
  'We need to choose how to release the new search experience. The change only affects how results are ranked; saved searches keep working exactly as they do today.',
  '',
  'A small group of early users tried the feature. They found relevant results more quickly, but their feedback did not cover every search category or every connection speed.',
  '',
  '### Trade-offs',
  '',
  '- **Gradual rollout.** We watch the response before everyone sees it, and some users keep the previous ranking for a while.',
  '- **Rollout to everyone.** The experience stays consistent and feedback is easier to compare, but an issue would reach more people before we could roll back.',
  '',
  'Support can review reports from either rollout. A limited rollout is easier to investigate at first because fewer sessions are affected.',
  '',
  'The release can be rolled back without a data migration, so the remaining question is how much initial exposure we are comfortable with.',
  '',
  'If we start with a small group, we first need to decide how to choose that group so it represents different search habits and devices without leaving out frequent users.',
  '',
  'During the trial, support will separate reports about result quality from reports about latency so each one can be investigated independently.',
  '',
  'The previous release changed only the empty state, and its rollout plan is not a precedent here: this change moves the ranking every result list uses.',
  '',
  'If we choose a small group, we also need a rule for when the group stops being representative, and that rule should be written before the trial starts.',
  '',
  'The quality signal is the share of searches that end in a click on a result; the risk signal is the number of searches that end without any interaction.',
  '',
  'Both signals are already recorded today, so the trial needs no new instrumentation and no change to how we store search history.',
  '',
  'The assistance team asked for a week of notice before any change reaches everyone, so they can review the reporting and prepare the answers for the most common questions.',
  '',
  'The documentation for saved searches does not change in either case, because the feature keeps the same behavior and the same settings.',
  '',
  'A rollback is one configuration change and takes less than a minute, so the plan we choose now is easy to reverse if the signals look wrong.',
  '',
  'In either case, we will review search quality and response times before deciding whether to keep the new ranking.',
].join(String.fromCharCode(10));
const SHORT_CONTEXT = 'The review left one finding, and the next stage starts with it.';

const questionCase = new URLSearchParams(window.location.search).get('case') ?? 'default';
const round: QuestionRound = {
  id: 'round-1', sessionId: 'session-1', turnId: '1', complete: true, answered: false,
  pages: [{ callId: 'call-1', sequence: 0, page: { question: 'Which **storage** should we use?', type: 'exclusive', options: [{ title: 'Local', description: 'Keep it local.' }, { title: 'Remote', description: 'Use a service.' }] }, questionId: 'question:call-1', contentRevision: 0 }],
};
const secondPage: RoundPage = { callId: 'call-2', sequence: 1, page: { question: 'Which **theme** should we use?', type: 'freetext' }, questionId: 'question:call-2', contentRevision: 0 };
const thirdPage: RoundPage = { callId: 'call-3', sequence: 2, page: { question: 'How many teams should join the **pilot**?', type: 'freetext' }, questionId: 'question:call-3', contentRevision: 1 };
const REVISION_CONTEXT = 'A team is a group with one lead and a shared queue. Count teams, not individual participants.';
/** The round-local revision state the revision cases present. */
function revisionState(): QuestionRound['revision'] {
  if (questionCase === 'revision-pending') return { status: 'pending', requestId: 'request-1', questionId: 'question:call-1', changed: [] };
  if (questionCase === 'revision-failed') return { status: 'failed', requestId: 'request-1', questionId: 'question:call-1', changed: [] };
  if (questionCase === 'revision-updated') {
    return {
      status: 'updated', requestId: 'request-1', questionId: 'question:call-1',
      changed: [{ questionId: 'question:call-1', requiresNewAnswer: false }, { questionId: 'question:call-3', requiresNewAnswer: true }],
    };
  }
  return undefined;
}
function revisionPages(revision: NonNullable<QuestionRound['revision']>): RoundPage[] {
  const first = revision.status === 'updated' ? { ...round.pages[0]!, page: { ...round.pages[0]!.page, context: REVISION_CONTEXT } } : round.pages[0]!;
  const third = revision.status === 'updated' ? thirdPage : { ...thirdPage, contentRevision: 0 };
  return [first, secondPage, third];
}
function QuestionScenario() {
  const outOfOrder = questionCase === 'out-of-order-page';
  const revision = revisionState();
  const [value, setValue] = useState<QuestionRound>(() => ({
    ...round,
    pages: revision === undefined ? (outOfOrder ? [secondPage] : round.pages) : revisionPages(revision),
    complete: !outOfOrder && questionCase !== 'waiting' && questionCase !== 'new-page',
    ...(revision === undefined ? {} : { revision }),
  }));
  const [hidden, setHidden] = useState(questionCase === 'hidden');
  const revisionDraft: StoredQuestionDraft | undefined = revision === undefined ? undefined : {
    answers: {
      'call-1': { choices: ['Local'], text: '', other: '', notes: 'What counts as one team?', revision: 0 },
      'call-2': { choices: [], text: 'Use the dark theme.', other: '', notes: '', revision: 0 },
      'call-3': { choices: [], text: 'Two teams.', other: '', notes: 'Keep the rollout small.', revision: 0 },
    },
    generalNotes: 'Share the decision at the next planning session.',
    pageAttachments: { 'call-3': [{ id: 'pilot-1', name: 'pilot-outline.pdf', bytes: 4096 }] },
    attachmentOrder: ['pilot-1'],
    active: { kind: 'page', callId: 'call-1' },
    updatedAt: '2026-11-12T10:00:00.000Z',
  };
  const storedDraft: StoredQuestionDraft | undefined = revisionDraft ?? (questionCase === 'draft' || questionCase === 'files' ? {
    answers: { 'call-1': { choices: ['Local'], text: '', other: '', notes: 'Restored from the host.' } },
    generalNotes: 'Restored Additional Notes.',
    pageAttachments: { 'call-1': [{ id: 'draft-1', name: 'storage-comparison.csv', bytes: 18432 }] },
    roundAttachments: [{ id: 'draft-2', name: 'review-notes.txt', bytes: 2048 }],
    attachmentOrder: ['draft-1', 'draft-2'],
    active: { kind: 'page', callId: 'call-1' },
    updatedAt: '2026-11-12T10:00:00.000Z',
  } : undefined);
  // The file case serves a draft-file port with restored attachments, so the answer
  // file controls and their states can be captured, and it records what a submission
  // would deliver so the browser lane can read the reply a real conversation receives.
  const filePort = questionCase === 'files' || revision !== undefined
    ? {
      save: async (file: { name: string; bytes: number }) => ({ id: 'att-' + file.name, name: file.name, bytes: file.bytes }),
      load: async () => 'YWJj',
    }
    : questionCase === 'files-failed'
      // A store that refuses the pick, so the footer's failure band can be captured.
      ? { save: async () => { throw new Error('The file could not be stored.'); }, load: async () => 'YWJj' }
      : undefined;
  const [reply, setReply] = useState<{ text: string; files: string[] } | null>(null);
  const [requested, setRequested] = useState<string | null>(null);
  const requestRevision = async (request: { questionId: string; reason: string; draft: { answers: Record<string, { notes: string }> } }) => {
    const callId = request.questionId.slice('question:'.length);
    setRequested(request.reason + ': ' + (request.draft.answers[callId]?.notes ?? ''));
    // Mirror the host: the durable attempt is published as this round's pending state.
    setValue(previous => ({ ...previous, revision: { status: 'pending', requestId: 'request-1', questionId: request.questionId, changed: [] } }));
    return 'request-1';
  };
  const form = <QuestionForm round={value} hidden={hidden} {...(storedDraft === undefined ? {} : { storedDraft })} {...(filePort === undefined ? {} : { files: filePort })} {...(revision === undefined ? {} : { onRequestRevision: requestRevision })} onSubmit={(text, files) => {
    setReply({ text, files: files.map(file => file.name) });
    if (questionCase === 'submit') setHidden(true);
  }} onDismiss={() => {}} />;
  const extras = <>
    {reply !== null && <output data-testid="answer-reply" data-files={reply.files.join(',')}>{reply.text}</output>}
    {requested !== null && <output data-testid="revision-request">{requested}</output>}
    {questionCase === 'new-page' && <button type="button" onClick={() => setValue(previous => ({ ...previous, pages: [...previous.pages, secondPage] }))}>Add page</button>}
    {outOfOrder && <>
      <input aria-label="Conversation composer" />
      <button type="button" onClick={() => setValue(previous => ({ ...previous, pages: [round.pages[0]!, secondPage] }))}>Deliver earlier page</button>
    </>}
  </>;
  // The compact seat composition: the strip lives in the same scrollport and sticky
  // composer stack as the real dock, so the low-height coverage exercises the seat budget
  // and keeps the composer and the strip's actions reachable together.
  if (query.get('seat') === '1') return <div className="dsh-kanban" style={{
    display: 'flex', flexDirection: 'column', height: '100dvh', overflow: 'hidden',
    '--dsh-composer-side-clearance': '16px',
    '--dsh-composer-dock-inset': '8px',
    '--dsh-composer-card-max-width': '720px',
  } as React.CSSProperties}>
    <div data-scroll-body="" style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column' }}>
      <div data-transcript="" style={{ flex: '1 0 auto', padding: 16, opacity: 0.7 }}>Ordinary conversation transcript (harness stand-in).</div>
      <div data-composer-seat="" style={{ position: 'sticky', bottom: 0, zIndex: 9, flex: 'none', display: 'flex', flexDirection: 'column' }}>
        <div data-composer-stack="" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <DockStrip>{form}</DockStrip>
          <div data-composer-stand-in="" style={{ boxSizing: 'border-box', width: 'calc(100% - 2 * var(--dsh-composer-side-clearance))', maxWidth: 'var(--dsh-composer-card-max-width)', margin: '0 auto', border: '1px solid var(--dsw-alias-border-l2,CanvasText)', borderRadius: 10, padding: '12px 14px', minHeight: 96, opacity: 0.75 }}>
            <textarea data-composer-input="" aria-label="Message" placeholder="Message or run a task" style={{ display: 'block', width: '100%', minHeight: 64, border: 0, background: 'transparent', color: 'inherit', font: 'inherit', resize: 'none', padding: 0 }} />
          </div>
        </div>
      </div>
    </div>
  </div>;
  return <div style={{ padding: 20, width: revision === undefined ? 520 : undefined }}>
    {form}
    {extras}
  </div>;
}

/**
 * Mounts the task drawer on a pre-set view state: the transient subagent peek, and
 * a claimed branch whose attach is still pending or already failed.
 */
function DrawerPeekScenario() {
  const [pageState] = useState(() => {
    const state = createBoardPageState();
    state.selectedTaskId = 'closed';
    const page = taskPageState(state, 'closed');
    // A claim is pending work over a task conversation, never over a subagent peek.
    const claim = query.get('claim');
    page.view = claim === null
      ? openPeek(
        { kind: 'conversation', sessionId: 's-closed', selectionRequired: false },
        { parentSessionId: 's-closed', sessionId: 'child-subagent', mode: 'continuable' },
      )
      : { kind: 'conversation', sessionId: 's-closed', selectionRequired: false };
    if (claim === 'pending') page.claim = { sessionId: 'fork-session' };
    if (claim === 'failed') page.claim = { sessionId: 'fork-session', error: 'The task stayed busy while the branch was attached. Try again.' };
    return state;
  });
  return <BoardView
    api={harness.api}
    pageState={pageState}
    onOpenSession={() => {}}
    renderConversation={(id, mode) => <div data-native={id} data-surface-mode={mode ?? 'conversation'} style={{ display: 'grid', gap: 6, alignContent: 'start', padding: 16, height: '100%', boxSizing: 'border-box' }}>
      <strong>{mode === 'peek' ? 'Subagent conversation' : 'Task conversation'}</strong>
      <span style={{ opacity: 0.7 }}>{id}</span>
    </div>}
  />;
}

/** Opens the planning card's drawer on its Coordination plan overview. */
function CoordinationScenario() {
  const [pageState] = useState(() => {
    const state = createBoardPageState();
    state.selectedTaskId = 'coord-owner';
    taskPageState(state, 'coord-owner').section = 'Coordination plan';
    return state;
  });
  return <div className="dsh-kanban" style={{ height: '100%' }}><BoardView api={harness.api} pageState={pageState} renderConversation={id => <div data-native={id} />} /></div>;
}

/** One fake Session face the drawer-sidebar spec expands and collapses. */
function fakeSidebarFace(sessionId: string) {
  let value = false;
  const listeners = new Set<() => void>();
  const expanded = {
    getSnapshot: () => value,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  const setExpanded = (next: boolean): void => { value = next; for (const listener of [...listeners]) listener(); };
  const face: SidebarSessionFace = { sessionId, expanded, setExpanded };
  return { face, setExpanded };
}

/**
 * Opens one task's drawer with the real workspace mounted through
 * `renderConversation`: a fake host port drives the rail, and the drawer's own
 * width controller decides the growth, the split, and the covered presentation.
 */
function DrawerSidebarScenario() {
  const [pageState] = useState(() => {
    const state = createBoardPageState();
    state.selectedTaskId = 'closed';
    return state;
  });
  const [sidebar] = useState(() => {
    const faces = new Map<string, ReturnType<typeof fakeSidebarFace>>();
    const ensure = (sessionId: string): ReturnType<typeof fakeSidebarFace> => {
      let held = faces.get(sessionId);
      if (held === undefined) { held = fakeSidebarFace(sessionId); faces.set(sessionId, held); }
      return held;
    };
    const port: SidebarPanelPort = { forSession: sessionId => ensure(sessionId).face };
    return { ensure, port };
  });
  useEffect(() => {
    (window as unknown as { __drawerSidebar?: { setExpanded(id: string, value: boolean): void } }).__drawerSidebar = {
      setExpanded: (id, value) => { sidebar.ensure(id).setExpanded(value); },
    };
  }, [sidebar]);
  // The same drawer on a host without the capability: the plugin mounts no
  // workspace at all and keeps its previous conversation markup.
  if (query.get('port') === 'none') {
    return <BoardView api={harness.api} pageState={pageState} renderConversation={id => <div data-native={id} style={{ display: 'grid', height: '100%' }} />} />;
  }
  return <BoardView
    api={harness.api}
    pageState={pageState}
    renderConversation={id => <ConversationWorkspace sessionId={id} port={sidebar.port} renderPanel={() => <div data-testid="fake-panel" style={{ padding: 16, height: '100%', boxSizing: 'border-box' }}>Files · Preview · Terminal</div>}>
      <div data-native={id} data-surface-mode="conversation" style={{ display: 'grid', gap: 6, alignContent: 'start', padding: 16, height: '100%', boxSizing: 'border-box' }}>
        <strong>Task conversation</strong>
        <span style={{ opacity: 0.7 }}>{id}</span>
      </div>
    </ConversationWorkspace>}
  />;
}

/**
 * Mounts the board with a control that hides and shows it, so a spec can prove a
 * dismissal survives the panel switch that used to undo it.
 */
function RetainedScenario() {
  const [shown, setShown] = useState(true);
  return <>
    <button type="button" onClick={() => setShown(previous => !previous)}>{shown ? 'Hide board' : 'Show board'}</button>
    {shown && <BoardView api={harness.api} renderConversation={id => <div data-native={id} />} />}
  </>;
}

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

/**
 * The board-update status on the Kanban page, above an ordinary chat's composer dock.
 * The dock keeps its own question-round failure and never presents the board's.
 */
function FeedStatusScenario() {
  const state = query.get('state') ?? 'failed';
  const healthy = state === 'healthy';
  // The round state keeps the question surface usable while the board feed is down.
  const withRound = healthy || state === 'round';
  // A host store returns the same snapshot until it changes; the harness mirrors that.
  const status = useMemo(() => {
    const value = { error: healthy ? null : { code: 'STREAM_FAILED', message: 'Kanban state stream ended; reconnecting.' } };
    return { getSnapshot: () => value, subscribe: () => () => {} };
  }, [healthy]);
  const view = useMemo(() => withRound
    ? { rounds: [round], errors: new Map() }
    : { rounds: [], errors: new Map([['session-1', { code: 'STREAM_FAILED', message: 'Question rounds stream ended; reconnecting.' }]]) }, [withRound]);
  const services = useMemo<QuestionDockServices>(() => ({
    view: { getSnapshot: () => view, subscribe: () => () => {} },
    track: () => () => {},
    retry: () => {},
    isSubmitted: () => false,
    focusedRoundId: () => undefined,
    submit: () => {},
    settle: () => {},
    rollback: () => {},
    assertSubmissionAllowed: () => {},
    dismiss: async () => [],
    answer: async () => [],
    noteRetirementFailure: () => {},
    clearRetirementFailure: () => {},
    drafts: { read: () => undefined, update: () => {}, clear: () => {}, flush: async () => {} },
    files: () => undefined,
    submitWithFiles: async (_sessionId, _roundId, text) => { void text; },
    requestRevision: async (_sessionId, _request) => 'request-1',
    discardFile: async () => {},
    focusComposer: () => {},
  }), [view]);
  // Production renders the strip as a sibling above the board root, never inside it.
  return <>
    <FeedStatus status={status} retry={() => {}} />
    <div className="dsh-kanban" style={{ height: '100%' }}>
      <div data-conversation="ordinary" style={{ display: 'grid', alignContent: 'start', gap: 12, padding: 20, width: 720, maxWidth: '100%' }}>
        <p style={{ margin: 0, opacity: 0.72 }}>Ordinary DSH chat (harness stand-in)</p>
        <QuestionDock sessionId="session-1" services={services} />
        <div data-composer-stand-in="" style={{ border: '1px solid var(--kb-line)', borderRadius: 10, padding: '12px 14px', opacity: 0.75 }}>Message or run a task, / commands, @ files or sessions</div>
      </div>
    </div>
  </>;
}

/** A task card and the gate strip, both bound to one real decision window. */
function DecisionScenario() {
  const long = query.get('long') === '1';
  // The scroll fixtures state their own explanation: long, short, or none at all.
  const decisionContextCase = query.get('dcontext');
  const questionContextCase = query.get('qcontext');
  const questionPages = Math.max(1, Number(query.get('qpages') ?? '1'));
  const withQuestion = query.get('question') === '1';
  const fileCount = Number(query.get('files') ?? '0');
  const noScope = query.get('noscope') === '1';
  // The composer can grow at runtime, so a test can cross the presentation threshold.
  const [composerHeight, setComposerHeight] = useState(() => Number(query.get('composer') ?? '96'));
  const [dockOpen, setDockOpen] = useState(true);
  useEffect(() => {
    const bridge = window as unknown as { __harnessSetComposer?: (value: number) => void; __harnessToggleDock?: (open: boolean) => void };
    bridge.__harnessSetComposer = setComposerHeight;
    bridge.__harnessToggleDock = setDockOpen;
    return () => { bridge.__harnessSetComposer = undefined; bridge.__harnessToggleDock = undefined; };
  }, []);
  // The scenario drives the real dock entry through a snapshot of its own: the fake
  // host replays it on subscribe, exactly as the client bridge does.
  const snapshot = useMemo(() => {
    const next = structuredClone(harness.snapshot());
    const hub = next.state.hubs[0]!;
    const board = hub.boards[0]!;
    const decisionContext = decisionContextCase === 'none'
      ? undefined
      : decisionContextCase === 'long'
        ? LONG_CONTEXT
        : decisionContextCase === 'short'
          ? SHORT_CONTEXT
          : long
            ? Array.from({ length: 6 }, () => 'The review left findings that need a decision before shipping.').join(String.fromCharCode(10) + String.fromCharCode(10))
            : 'The review left findings.';
    const decision = {
      question: 'How should this proceed?',
      ...(decisionContext === undefined ? {} : { context: decisionContext }),
      options: long
        ? Array.from({ length: 12 }, (_value, index) => ({ id: 'option-' + (index + 1), title: 'Option ' + (index + 1), description: 'Send it to stage ' + (index + 1) + '.', to: 'review' }))
        : [
          { id: 'ship', title: 'Ship it', description: 'Send it to done.', to: 'done' },
          { id: 'fix', title: 'Fix it', to: 'review' },
        ],
    };
    board.workflow = { name: 'Gated', initialColumnId: 'gate', columns: [
      { id: 'gate', name: 'Gate', decision },
      { id: 'review', name: 'Review' },
      { id: 'done', name: 'Done' },
    ], groups: [] };
    board.localStageIdentities = { gate: 'gate-identity', review: 'review-identity', done: 'done-identity' };
    const task: HubTask = {
      ...hub.tasks[0]!,
      id: 'decision-task',
      title: 'Choose the path',
      columnId: 'gate',
      position: 0,
      operation: null,
      pendingTransition: undefined,
      sessionIds: ['s-decision'],
      closedSessionIds: [],
      worktree: null,
      stageEntry: { id: 'entry-gate', columnId: 'gate', stageIdentity: 'gate', enteredAt: '2026-01-01T00:00:00.000Z' },
    };
    hub.tasks = [task];
    return next;
  }, [long]);
  const api = useMemo(() => ({
    subscribe: (listener: (value: KanbanSnapshot) => void) => { listener(snapshot); return () => {}; },
    snapshot: async () => snapshot,
  }) as unknown as ClientApi, [snapshot]);
  const task = snapshot.state.hubs[0]!.tasks[0]!;
  const columns = snapshot.state.hubs[0]!.boards[0]!.workflow.columns;
  const workflow = snapshot.state.hubs[0]!.boards[0]!.workflow;
  const [controller] = useState(() => {
    const windowMs = query.get('windowMs');
    const fail = query.get('fail') === '1';
    return new DecisionWindowController({
      ...(windowMs === null ? {} : { windowMs: Number(windowMs) }),
      run: async command => {
        const target = window as unknown as { __decisionCommands?: unknown[] };
        target.__decisionCommands = [...(target.__decisionCommands ?? []), command];
        if (fail) throw new Error('The destination stage changed before the choice was applied.');
        return harness.snapshot();
      },
    });
  });
  const [autoRun] = useState(() => new AutoRunController({ run: async () => harness.snapshot() }));
  const [reply, setReply] = useState<{ text: string; files: string[] } | null>(null);
  // One question round by default; ?rounds=N stacks N rounds so the dock and the seat
  // can be exercised with more than one block waiting above the composer.
  const questionRounds = useMemo<QuestionRound[]>(() => {
    const first = round.pages[0]!;
    const context = questionContextCase === 'long' ? LONG_CONTEXT : questionContextCase === 'short' ? SHORT_CONTEXT : undefined;
    return Array.from({ length: Math.max(1, Number(query.get('rounds') ?? '1')) }, (_value, index) => ({
      ...round,
      id: 'round-dock-' + index,
      turnId: String(index + 1),
      sessionId: 's-decision',
      // A page count lets the lane drive Next and Back, and the explanation case gives
      // every page of every round the same deterministic body.
      pages: Array.from({ length: questionPages }, (_page, pageIndex) => ({
        ...first,
        callId: 'call-' + (index + 1) + (pageIndex === 0 ? '' : '-' + (pageIndex + 1)),
        questionId: 'question:call-' + (index + 1) + (pageIndex === 0 ? '' : '-' + (pageIndex + 1)),
        contentRevision: 0,
        sequence: pageIndex,
        page: {
          ...first.page,
          ...(context === undefined ? {} : { context }),
          question: pageIndex > 0 ? 'Follow-up page ' + (pageIndex + 1) : index === 0 ? 'Which **storage** should we use?' : 'Follow-up question ' + (index + 1),
        },
      })),
    }));
  }, []);
  const [openRounds, setOpenRounds] = useState<Record<string, boolean>>({});
  const questionDraft = fileCount === 0 ? undefined : {
    answers: { 'call-1': { choices: [], text: '', other: '', notes: '' } },
    generalNotes: '',
    pageAttachments: { 'call-1': Array.from({ length: fileCount }, (_value, index) => ({ id: 'file-' + index, name: 'review-notes-' + index + '.txt', bytes: 1024 + index })) },
    roundAttachments: [],
    attachmentOrder: Array.from({ length: fileCount }, (_value, index) => 'file-' + index),
    active: { kind: 'page' as const, callId: 'call-1' },
    updatedAt: '2026-11-12T10:00:00.000Z',
  };
  // The host conversation root is viewport-sized and hides its overflow in the active
  // phase; the seat stays sticky at the bottom of the scroller, as the real composer does.
  const embedded = query.get('embed');
  const offset = Number(query.get('offset') ?? '0');
  const rootStyle = {
    display: 'flex', flexDirection: 'column',
    height: embedded === null ? (offset === 0 ? '100dvh' : 'calc(100dvh - ' + offset + 'px)') : embedded + 'px',
    marginTop: offset === 0 ? undefined : offset + 'px',
    overflow: 'hidden',
    '--dsh-composer-side-clearance': '16px',
    '--dsh-composer-dock-inset': '8px',
    '--dsh-composer-card-max-width': '720px',
  } as React.CSSProperties;
  // A host may render the dock slot through a wrapper that creates no box of its own;
  // the seat must still find the strips behind it. This switch reproduces that shape.
  const nestedDockSlot = query.get('nested') === '1';
  const dockEntries = <>
    {dockOpen && <DecisionDock sessionId="s-decision" api={api} controller={controller} />}
    {dockOpen && withQuestion && questionRounds.map((value, index) => {
      // The oldest round is expanded; every round that arrives later starts collapsed.
      const open = openRounds[value.id] ?? index === 0;
      return <DockStrip key={value.id} visible={query.get('submitted') !== '1'}>
        <QuestionForm round={value} collapsed={!open} onToggleCollapsed={() => setOpenRounds(previous => ({ ...previous, [value.id]: !open }))} {...(index === 0 && questionDraft !== undefined ? { storedDraft: questionDraft } : {})} {...(fileCount === 0 ? {} : { files: { save: async (file: { name: string; bytes: number }) => ({ id: 'picked-' + file.name, name: file.name, bytes: file.bytes }), load: async () => 'YWJj' } })} onSubmit={(text: string, files: readonly { name: string }[]) => setReply({ text, files: files.map(file => file.name) })} onDismiss={() => {}} />
      </DockStrip>;
    })}
  </>;
  const content = <div data-scroll-body="" style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column' }}>
    <div data-transcript="" style={{ flex: '1 0 auto', padding: 16 }}>
      <div style={{ display: 'grid', gap: 18, alignContent: 'start', width: 560 }}>
        <TaskCard task={task} column={columns[0]!} projectName="API" attention={EMPTY_ATTENTION} selectionMode={false} selected={false}
          autoRun={autoRun} autoMode={autoModeView(task, workflow)} onToggleAutoMode={() => {}} onOpen={() => {}} onToggleSelect={() => {}} onBeginDrag={() => {}} shouldSuppressClick={() => false}
          decision={{ label: 'Decision needed' }} decisionWindow={controller} />
        <p data-transcript-line="" style={{ margin: 0, opacity: 0.7 }}>Ordinary conversation transcript (harness stand-in).</p>
      </div>
    </div>
    <div data-composer-seat="" style={{ position: 'sticky', bottom: 0, zIndex: 9, willChange: 'transform', flex: 'none', display: 'flex', flexDirection: 'column' }}>
      {/* The host nests the entries and the composer card in one stack inside the sticky seat. */}
      <div data-composer-stack="" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {nestedDockSlot ? <div data-host-dock-slot="" style={{ display: 'contents' }}>{dockEntries}</div> : dockEntries}
      <div data-composer-stand-in="" style={{ boxSizing: 'border-box', width: 'calc(100% - 2 * var(--dsh-composer-side-clearance))', maxWidth: 'var(--dsh-composer-card-max-width)', margin: '0 auto', border: '1px solid var(--dsw-alias-border-l2,CanvasText)', borderRadius: 10, padding: '12px 14px', minHeight: composerHeight, opacity: 0.75 }}>
        <textarea data-composer-input="" aria-label="Message" placeholder="Message or run a task" style={{ display: 'block', width: '100%', minHeight: 64, border: 0, background: 'transparent', color: 'inherit', font: 'inherit', resize: 'none', padding: 0 }} />
      </div>
      {reply === null ? null : <output data-testid="question-reply" data-files={reply.files.join(',')}>{reply.text}</output>}
      </div>
    </div>
  </div>;
  // A host-like header band above the scrollport: nothing docked or portaled may cover it.
  const framed = <>
    <div data-header="" style={{ flex: 'none', display: 'flex', alignItems: 'center', height: 40, padding: '0 12px', borderBottom: '1px solid var(--kb-line, CanvasText)', opacity: 0.8 }}>Conversation tabs (harness stand-in)</div>
    {content}
  </>;
  // The no-scope variant proves the strip is self-sufficient outside the Kanban page.
  return noScope ? <div data-no-scope="" style={rootStyle}>{framed}</div> : <div className="dsh-kanban" style={rootStyle}>{framed}</div>;
}

/** One card whose first execution is being prepared, before the countdown arms. */
function PreparingCardScenario() {
  const base = harness.snapshot().state.hubs[0]!.tasks[0]!;
  const column: Column = { id: 'review', name: 'Review', onEnterPrompt: 'Review carefully.' };
  const task: Task = { ...base, id: 'preparing-task', title: 'Preparing task', columnId: 'review', position: 0, operation: null, pendingTransition: undefined, sessionIds: [], closedSessionIds: [], worktree: null, instructionPending: { columnId: 'review', enteredAt: 7 } };
  const [autoRun] = useState(() => {
    const controller = new AutoRunController({ run: async () => harness.snapshot() });
    // The run never resolves: this is the window the preparation owns before the countdown.
    void controller.prepare({ taskId: task.id, columnId: 'review', enteredAt: 7, instruction: 'Review carefully.' }, () => new Promise<void>(() => {}));
    return controller;
  });
  return <div className="dsh-kanban" style={{ display: 'grid', gap: 18, alignContent: 'start', padding: 24, width: 460 }}>
    <TaskCard task={task} column={column} projectName="API" attention={EMPTY_ATTENTION} selectionMode={false} selected={false}
      autoRun={autoRun} autoMode={autoModeView(task, { name: 'Flow', initialColumnId: 'review', columns: [column], groups: [] })}
      onToggleAutoMode={() => {}} onOpen={() => {}} onToggleSelect={() => {}} onBeginDrag={() => {}} shouldSuppressClick={() => false} />
  </div>;
}

/** Two cards of an agent board: one waiting for its agent preset, one reporting a model fallback. */
function AgentStatusCardsScenario() {
  const base = harness.snapshot().state.hubs[0]!.tasks[0]!;
  const column: Column = { id: 'design', name: 'Design', agent: 'designer', onEnterPrompt: 'Design it.' };
  const waiting: Task = { ...base, id: 'waiting-agent', title: 'Waiting for the designer', columnId: 'design', position: 0, operation: null, pendingTransition: undefined, sessionIds: [], closedSessionIds: [], worktree: null, instructionPending: { columnId: 'design', enteredAt: 7, hold: { code: 'agent-preset-unavailable', agent: 'designer', preset: 'ux-design' } } };
  const fallback: Task = { ...base, id: 'fallback-agent', title: 'Designer on another model', columnId: 'design', position: 1, operation: null, pendingTransition: undefined, sessionIds: ['s-fallback'], closedSessionIds: [], worktree: null, sessionRoles: { 's-fallback': { agent: 'designer', modelFallback: { requested: { provider: 'deepseek', model: 'reason' }, inUse: { provider: 'deepseek', model: 'chat' } } } } };
  const [autoRun] = useState(() => new AutoRunController({ run: async () => harness.snapshot() }));
  return <div className="dsh-kanban" style={{ display: 'grid', gap: 18, alignContent: 'start', padding: 24, width: 460 }}>
    {[waiting, fallback].map(task => <TaskCard key={task.id} task={task} column={column} projectName="API" attention={EMPTY_ATTENTION} selectionMode={false} selected={false}
      autoRun={autoRun}
      autoMode={autoModeView(task, { name: 'Flow', initialColumnId: 'design', columns: [column], groups: [] })}
      onToggleAutoMode={() => {}} onOpen={() => {}} onToggleSelect={() => {}} onBeginDrag={() => {}} shouldSuppressClick={() => false} />)}
  </div>;
}

/** A board whose workflow declares an agent and binds a stage to it. */
const AGENT_BOARD_YAML = [
  'name: Agent board',
  'initial_column: backlog',
  'agents:',
  '  - id: main',
  '    name: Main',
  '  - id: designer',
  '    name: UX Design',
  '    preset: standard',
  'columns:',
  '  - id: backlog',
  '    label: Backlog',
  '  - id: design',
  '    label: Design',
  '    agent: designer',
  '    on_enter_prompt: |',
  '      Design the feature and record the result.',
  '  - id: done',
  '    label: Done',
  '',
].join(String.fromCharCode(10));

/** The stage editor opened on a stage that names an agent. */
function AgentStageEditorScenario() {
  const columns: Column[] = [
    { id: 'design', name: 'Design', agent: 'designer', onEnterPrompt: 'Design the feature and record the result.' },
    { id: 'done', name: 'Done' },
  ];
  return <StageEditorDialog hubId="hub" boardId="board" revision={1} initialStageId="design" column={columns[0]!} columns={columns}
    agents={[{ id: 'main', name: 'Main' }, { id: 'designer', name: 'UX Design', preset: 'standard' }]}
    tasks={[]} attention={{}} api={harness.api}
    run={async () => harness.snapshot()}
    onClose={() => {}} onSaved={() => {}} />;
}

/** The board configuration opened on a board that declares an agent. */
function AgentDefaultsScenario() {
  const workflow = parseWorkflow(AGENT_BOARD_YAML);
  const board = { id: 'board', name: 'Agent board', workflowYaml: AGENT_BOARD_YAML, workflow, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
  const hub = { id: 'hub', name: 'Harness Hub', revision: 3, projects: [], boards: [board], tasks: [], notes: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
  const source = useMemo<AgentPresetPortSource>(() => ({ getSnapshot: () => harnessPresetPort, subscribe: () => () => {} }), []);
  // The real overlay is the faithful frame: its dialog owns the padding, the header, and
  // the tab row, so a screenshot of the panel alone would misreport the spacing.
  return <AgentPresetProvider source={source}><BoardConfigurationOverlay boardId={board.id} hub={hub} run={async () => harness.snapshot()} api={harness.api}
    nativeSeat={stubNativeSeat()} onClose={() => {}} /></AgentPresetProvider>;
}

/** The stage editor opened on a stage that authors a decision gate. */
function DecisionEditorScenario() {
  const columns: Column[] = [
    { id: 'gate', name: 'Gate', decision: { question: 'How should this proceed?', context: 'The review left findings.', options: [
      { id: 'ship', title: 'Ship it', description: 'Send it to done.', to: 'done' },
      { id: 'fix', title: 'Fix it', to: 'review' },
    ] } },
    { id: 'review', name: 'Review' },
    { id: 'done', name: 'Done' },
  ];
  return <StageEditorDialog hubId="hub" boardId="board" revision={1} initialStageId="gate" column={columns[0]!} columns={columns} tasks={[]} attention={{}}
    api={harness.api}
    run={async command => { const target = window as unknown as { __editorCommands?: unknown[] }; target.__editorCommands = [...(target.__editorCommands ?? []), command]; return harness.snapshot(); }}
    onClose={() => {}} onSaved={() => {}} />;
}

function App() {
  if (scenario === 'preparing-card') return <>
    <style>{themeFixture}</style><style>{styles}</style><ThemeSync />
    <PreparingCardScenario />
  </>;
  if (scenario === 'session-diagnosis') return <>
    <style>{themeFixture}</style><style>{styles}</style><ThemeSync />
    <BoardView api={harness.api} renderConversation={id => <div data-native={id} />} />
    {/* The same seat the plugin registers in every native conversation, shown in an ordinary chat. */}
    <div data-conversation="ordinary" style={{ maxWidth: 760, margin: '24px auto', padding: '0 16px' }}>
      <SessionDiagnosis
        sessionId="s-long-0"
        session={{ openState: 'error', openError: { code: 'SESSION_QUERY_CORRUPT_SESSION', message: 'stored session failed validation: PTC dispatch repeats subCallId' } }}
        port={{
          // A repaired fixture reports the conversation as observed on the next check.
          inspect: async () => recoveredScenario
            ? { observation: null }
            : { observation: { state: 'unreadable' as const, cause: 'stored session failed validation: PTC dispatch repeats subCallId' }, location: { kind: 'jsonl', path: '/dsh/sessions/p/session-s-long-0/session.v4.jsonl.zstd', revision: 'r1' } },
          repair: async () => {
            (window as unknown as { __kanbanRepairCalls?: number }).__kanbanRepairCalls = ((window as unknown as { __kanbanRepairCalls?: number }).__kanbanRepairCalls ?? 0) + 1;
            return { backupPath: '/dsh/session-repair-backups/kanban/s-long-0/stamp/session.v4.jsonl.zstd', renamed: 1 };
          },
        }}
      />
    </div>
  </>;
  if (scenario === 'scripted') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><BoardView api={harness.api} renderConversation={id => <div data-native={id} />} /></>;
  if (scenario === 'handoff') return <><style>{themeFixture}</style><ThemeSync /><div className="dsh-kanban" style={{ padding: 24 }}><ScriptedHandoffNodeView node={{ data: { seq: 1, time: 1, content: [{ type: 'text', text: 'Scripted result from CI · Execution synthetic-run · Exit passed\nCI passed. [REDACTED]' }], source: { kind: 'scripted-handoff', form: 'notice', summary: 'CI → Manual review' }, producer: { role: 'inject', label: 'scripted-handoff' }, form: 'notice' } } as never} slots={{ entriesOfSlot: () => [], subscribe: () => () => {} }} t={((key: string) => key) as never} /></div></>;
  if (scenario === 'coordination' || scenario === 'coordination-draft' || scenario === 'coordination-stopped' || scenario === 'coordination-cross-board' || scenario === 'coordination-auto-start') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><CoordinationScenario /></>;
  if (scenario === 'coordination-workflow' || scenario === 'coordination-board' || scenario === 'coordination-holds' || scenario === 'coordination-pending') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><BoardView api={harness.api} renderConversation={id => <div data-native={id} />} /></div></>;
  if (scenario === 'history' || scenario === 'history-long') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><BoardView api={harness.api} renderConversation={id => <div data-native={id} />} /></div></>;
  if (scenario === 'hubs') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><BoardView api={harness.api} renderConversation={id => <div data-native={id} />} /></div></>;
  if (scenario === 'appearance' || scenario === 'notes' || scenario === 'presence') return <><style>{themeFixture}</style><ThemeSync /><BoardView api={harness.api} renderConversation={id => <div data-native={id} />} onMarkAllRead={() => {}} /></>;
  if (scenario === 'drawer-tabs') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><BoardView api={harness.api} renderConversation={id => <div data-native={id} />} sessionTitles={drawerTabTitles} /></div></>;
  if (scenario === 'move') return <><style>{themeFixture}</style><ThemeSync /><BoardView api={harness.api} renderConversation={id => <div data-native={id} />} /></>;
  if (scenario === 'prepare' || scenario === 'prepare-restricted') return <><style>{themeFixture}</style><ThemeSync /><BoardView api={harness.api} renderConversation={id => <div data-native={id} />} /></>;
  if (scenario === 'stage-idle') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><BoardView api={harness.api} renderConversation={id => <div data-native={id} />} /></div></>;
  if (scenario === 'auto' || scenario === 'agent-pause' || scenario === 'declared' || scenario === 'declared-failed') return <><style>{themeFixture}</style><ThemeSync /><BoardView api={harness.api} renderConversation={id => <div data-native={id} />} /></>;
  if (scenario === 'routed') return <><style>{themeFixture}</style><ThemeSync /><BoardView api={harness.api} renderConversation={id => <div data-native={id} />} /></>;
  if (scenario === 'stale-route') return <><style>{themeFixture}</style><ThemeSync /><BoardView api={harness.api} renderConversation={id => <div data-native={id} />} /></>;
  if (scenario === 'project-relocation') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><RelocationEditorScenario /></div></>;
  if (scenario === 'relocation-list') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><RelocationListScenario /></>;
  if (scenario === 'schedules') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><SchedulesScenario /></>;
  if (scenario === 'project-editor') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><ProjectEditorScenario /></div></>;
  if (scenario === 'workflow') return <><style>{styles}</style><div className="dsh-kanban" style={{ height: '100%' }}><WorkflowScenario /></div></>;
  if (scenario === 'board-transfer') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><WorkflowScenario seat={stubNativeSeat()} /></div></>;
  if (scenario === 'board-model' || scenario === 'board-mcp') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><WorkflowScenario seat={stubNativeSeat()} /></div></>;
  if (scenario === 'board-model-no-seat') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><WorkflowScenario /></div></>;
  if (scenario === 'board-preset' || scenario === 'board-preset-notice') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><BoardModelNoticeScenario /></>;
  if (scenario === 'agent-stage-editor') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><AgentStageEditorScenario /></>;
  if (scenario === 'agent-status-cards') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><AgentStatusCardsScenario /></>;
  if (scenario === 'board-agents') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><AgentDefaultsScenario /></div></>;
  if (scenario === 'board-model-notice') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><BoardModelNoticeScenario /></>;
  if (flowScenario) return themed
    ? <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><BoardView api={harness.api} renderConversation={id => <div data-native={id} />} onMarkAllRead={() => {}} /></div></>
    : <><style>{styles}</style><div className="dsh-kanban" style={{ height: '100%' }}><BoardView api={harness.api} renderConversation={id => <div data-native={id} />} /></div></>;
  if (scenario === 'publishing' && themed) return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><PublishingScenario auth={sharingAuth} /></div></>;
  if (scenario === 'publishing') return <><style>{styles}</style><div className="dsh-kanban" style={{ height: '100%' }}><PublishingScenario auth={sharingAuth} /></div></>;
  if (scenario === 'project-adoption' && themed) return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><ProjectAdoptionScenario /></div></>;
  if (scenario === 'project-adoption') return <><style>{styles}</style><div className="dsh-kanban" style={{ height: '100%' }}><ProjectAdoptionScenario /></div></>;
  if (scenario === 'relocation-board') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><BoardView api={harness.api} renderConversation={id => <div data-native={id} />} /></div></>;
  if (scenario === 'retained' || scenario === 'retained-many' || scenario === 'retained-external') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><RetainedScenario /></div></>;
  if (scenario === 'sharing') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><BoardView api={harness.api} renderConversation={id => <div data-native={id} />} /></div></>;
  if (scenario === 'drawer-peek') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><DrawerPeekScenario /></div></>;
  if (scenario === 'drawer-sidebar') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><DrawerSidebarScenario /></div></>;
  if (scenario === 'decision-editor') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><DecisionEditorScenario /></>;
  if (scenario === 'task-files-themed') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><BoardView api={harness.api} renderConversation={id => <div data-native={id} />} /></div></>;
  if (scenario === 'decision') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><DecisionScenario /></>;
  if (scenario === 'question') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban"><QuestionScenario /></div></>;
  if (scenario === 'feed-status') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><FeedStatusScenario /></>;
  if (scenario === 'task-message') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><TaskMessageScenario /></div></>;
  if (scenario === 'stage-rows') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><StageRowsScenario /></div></>;
  if (scenario === 'stage-notice') return <><style>{themeFixture}</style><style>{styles}</style><ThemeSync /><div className="dsh-kanban" style={{ height: '100%' }}><StageNoticeScenario /></div></>;
  return <BoardView api={harness.api} renderConversation={id => <div data-native={id} />} />;
}

createRoot(document.getElementById('root')!).render(<App />);
(window as unknown as { __harnessCommands: () => readonly Command[] }).__harnessCommands = () => harness.commands();
(window as unknown as { __harnessReady: boolean }).__harnessReady = true;
