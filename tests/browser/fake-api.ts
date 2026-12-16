import type { Board, BoardState, ClientApi, Command, ConversationModelOutcome, ConversationPresetOutcome, ModelSelection, DriveBrowseView, DriveDiscoveryView, HubSchedule, HubScheduleRuntime, HubSharingView, HubState, HubTask, KanbanSnapshot, KanbanState, LocalDriveRequest, LocalDriveResult, Note, RetainedCheckout, SessionObservation, SharingCommand, WorkflowExportResult, WorkflowImportPlan } from '../../src/shared/types.js';
import { NO_PENDING_USER_WORK } from '../../src/shared/types.js';
import { requireProjectPath } from '../../src/shared/project.js';
import { pendingUserWork } from '../../src/domain/pending-user-work.js';
import { defaultWorktreeDestination, taskTitleSlug } from '../../src/shared/worktree-name.js';
import { applyInitialEntry, applyMove, applyRunInstruction, createEnteredAtSource } from '../support/in-memory-board.js';
import { transitions } from '../support/transition-rules.js';
import { parseWorkflow } from '../../src/domain/workflow.js';
import { writeBoardModelField } from '../../src/domain/board-model-field.js';
import { writeBoardAgentPresetField } from '../../src/domain/board-agent-preset-field.js';
import { renameTaskStage, updateStage } from '../../src/domain/stage-update.js';
import type { TaskHistoryEntry } from '../../src/shared/task-history.js';
import type { CoordinationEntryFact, CoordinationGate, CoordinationHold, CoordinationPlan, CoordinationPrerequisite, CoordinationRelease, CoordinationStageRef } from '../../src/shared/coordination.js';
import type { ScriptedHold } from '../../src/shared/scripted.js';
import type { DeferredFirstExecution } from '../../src/shared/types.js';

export interface HarnessApi {
  api: ClientApi;
  snapshot(): TestSnapshot;
  commands(): readonly Command[];
  sharingCommands(): readonly SharingCommand[];
  /** Applies a host-driven board change and publishes it, as a team update or an automatic advance would. */
  mutate(change: (state: TestSnapshot['state']) => void): void;
}
export type TestSnapshot = KanbanSnapshot & { state: KanbanState & Omit<BoardState, 'settings'> & { settings: any } };

export interface HarnessOptions { scripted?: import('../../src/shared/scripted.js').ScriptedPhase; scriptedDelivery?: 'failed'; scriptedRefusal?: boolean; scriptedManyParameters?: boolean; scriptedFailure?: 'infrastructure' | 'diagnostic'; scriptedHold?: 'job' | 'pending'; stageUpdateFailure?: boolean; history?: 'short' | 'long'; recorded?: boolean; staleRoute?: boolean; attention?: boolean; presence?: boolean; hubs?: number; restricted?: boolean; restrictedNext?: boolean; runFailure?: boolean; persist?: boolean; pending?: boolean; auto?: boolean; declared?: boolean; declaredFailed?: boolean; detect?: 'git' | 'folder'; prepare?: 'plain' | 'restricted'; initialInstruction?: boolean; agentPause?: boolean; notes?: boolean; idle?: boolean; sharing?: Record<string, HubSharingView>; shareFailure?: boolean; shareRefusal?: boolean; folderRefusal?: boolean; retained?: RetainedCheckout[]; relocation?: Array<'waiting' | 'failed' | null>; extraProject?: boolean; drive?: 'ready' | 'empty' | 'app-missing' | 'unsupported' | 'error'; schedules?: HubSchedule[]; scheduleRuntime?: HubScheduleRuntime; modelCatalogFailure?: boolean; mcpServers?: string[]; projectAdoption?: boolean;
  /** Sets both fixture projects' worktree policy, so the notice and Git surfaces can be captured. */
  projectPolicy?: 'ask' | 'always' | 'never';
  /** Names the board's default model and what its conversations report back when it cannot be applied. */
  boardModel?: { model: ModelSelection; fallback?: ConversationModelOutcome };
  /** Names the board's default agent preset, as the Defaults control writes it. */
  boardPreset?: string;
  /** What the board's default preset outcome is on every conversation this fake creates. */
  conversationPreset?: ConversationPresetOutcome;
  /** Conversations the plugin could not observe, keyed by Session id. */
  conversationObservations?: Record<string, SessionObservation>;
  /** Exposes the transfer reads and answers them with a fixed plan, for the export/import surfaces. */
  transfer?: { exportResult?: WorkflowExportResult; importPlan?: WorkflowImportPlan };
  /** Seeds attachments on the short task, so the Info file surface can be captured. */
  taskFiles?: boolean;
  /** Gives one task several open conversations with their own execution and attention facts. */
  drawerTabs?: boolean;
  /** Adds the attached-checkout card the board deletion surfaces capture. */
  boardDeletionFixtures?: boolean;
  /** Adds the failed worktree-removal card the appearance notice captures. */
  appearanceFixtures?: boolean;
  /** Seeds one Hub-local coordination aggregate, with its plans, holds, and planned creation. */
  coordination?: CoordinationFixture; }

/** The records one coordination fixture seeds into the Hub. */
export interface CoordinationFixture {
  /** Extra cards the fixture references; they join the board with the base tasks. */
  readonly tasks?: readonly HubTask[];
  /** Extra boards the fixture references, each with its own stage identities. */
  readonly boards?: readonly Board[];
  readonly plans: readonly CoordinationPlan[];
  readonly entries?: readonly CoordinationEntryFact[];
  readonly releases?: readonly CoordinationRelease[];
  /** The exact retained request each named card carries. */
  readonly holds?: Readonly<Record<string, CoordinationHold>>;
  /** A saved result each named card could not deliver because a coordination gate retained it. */
  readonly scriptedHolds?: Readonly<Record<string, CoordinationHold>>;
  /** The planned first execution each named card waits on. */
  readonly deferred?: Readonly<Record<string, DeferredFirstExecution>>;
}

/** The stable stage identities every coordination fixture gate resolves against. */
export const COORDINATION_STAGE_IDENTITIES = { explore: 'harness-explore-identity', propose: 'harness-propose-identity', apply: 'harness-apply-identity' } as const;

const COORDINATION_AT = '2026-11-20T09:00:00.000Z';

function coordinationStage(columnId: 'explore' | 'propose' | 'apply'): CoordinationStageRef {
  return { columnId, stageIdentity: COORDINATION_STAGE_IDENTITIES[columnId] };
}

function coordinationPrerequisite(id: string, taskId: string, columnId: 'explore' | 'propose' | 'apply'): CoordinationPrerequisite {
  return { id, taskId, stage: coordinationStage(columnId) };
}

function coordinationGate(id: string, taskId: string, destination: 'propose' | 'apply', prerequisites: readonly CoordinationPrerequisite[], paragraph: string): CoordinationGate {
  return { id, taskId, stage: coordinationStage(destination), prerequisites: [...prerequisites], unlockContext: paragraph };
}

/**
 * The standard coordination scenario: one planning card, a held entry waiting on a
 * missing milestone, an invalid held reference that is also an issue, a released
 * entry whose delivery is unconfirmed, a plain future rule, a planned creation, and
 * enough members for the overview index to scroll.
 */
export interface CoordinationScenarioOptions {
  /** Adds one card whose saved scripted result a coordination gate refuses to deliver. */
  readonly scriptedHold?: boolean;
}

export function coordinationScenario(state: 'active' | 'stopped' | 'draft', options: CoordinationScenarioOptions = {}): CoordinationFixture {
  const planId = 'coord-plan';
  const gates: CoordinationGate[] = [
    coordinationGate('gate-b-apply', 'coord-b', 'apply', [coordinationPrerequisite('prereq-b-apply', 'coord-a', 'apply')], 'Check the saved-filter implementation against the final contract from card A before merging.'),
    coordinationGate('gate-b-propose', 'coord-b', 'propose', [coordinationPrerequisite('prereq-b-propose', 'coord-a', 'propose')], 'Read the filter contract in card A before implementing the saved filters.'),
    coordinationGate('gate-invalid', 'coord-invalid', 'apply', [coordinationPrerequisite('prereq-invalid', 'coord-gone', 'apply')], 'The legacy fallback is retired; verify no build path still resolves it.'),
    coordinationGate('gate-unconfirmed', 'coord-unconfirmed', 'apply', [coordinationPrerequisite('prereq-unconfirmed', 'coord-a', 'apply')], 'Read the analytics contract before reconciling the totals.'),
    coordinationGate('gate-c', 'coord-c', 'apply', [coordinationPrerequisite('prereq-c', 'coord-a', 'apply')], 'Refresh the migration notes with the contract card A settles.'),
    coordinationGate('gate-deferred', 'coord-deferred', 'apply', [coordinationPrerequisite('prereq-deferred', 'coord-a', 'propose')], 'Backfill only the preference rows the contract covers.'),
    ...(options.scriptedHold === true ? [coordinationGate('gate-scripted', 'coord-scripted', 'apply', [coordinationPrerequisite('prereq-scripted', 'coord-a', 'propose')], 'Deliver only the report the contract card A settles.')] : []),
    ...Array.from({ length: 7 }, (_, index) => coordinationGate('gate-member-' + index, 'coord-member-' + index, 'apply', [coordinationPrerequisite('prereq-member-' + index, 'coord-a', 'propose')], 'Release checklist ' + index + ' waits for the contract card.')),
  ];
  const members = [...new Set(gates.map(gate => gate.taskId))];
  const revision = state === 'active' ? 3 : state === 'stopped' ? 4 : 2;
  const gatesCopy = (): CoordinationGate[] => structuredClone(gates);
  const plan: CoordinationPlan = {
    id: planId,
    ownerTaskId: 'coord-owner',
    boardId: 'board',
    projectId: 'p',
    state,
    revision,
    members,
    gates: gatesCopy(),
    ...(state === 'draft' ? {} : { lastActive: { revision: state === 'active' ? revision : 3, activatedAt: COORDINATION_AT, members: [...members], gates: gatesCopy() } }),
    createdAt: COORDINATION_AT,
    updatedAt: COORDINATION_AT,
  };
  // A draft never retains a request; the other states keep the two actual holds.
  const planState: 'active' | 'stopped' = state === 'stopped' ? 'stopped' : 'active';
  // A stopped plan still enforces the last activated revision, not its pending one.
  const planRevision = 3;
  const holds: Record<string, CoordinationHold> = state === 'draft' ? {} : {
    'coord-b': { planId, gateId: 'gate-b-propose', planRevision, planState, missing: [{ prerequisiteId: 'prereq-b-propose', taskId: 'coord-a', stageIdentity: COORDINATION_STAGE_IDENTITIES.propose }], at: COORDINATION_AT },
    'coord-invalid': { planId, gateId: 'gate-invalid', planRevision, planState, missing: [{ prerequisiteId: 'prereq-invalid', taskId: 'coord-gone', stageIdentity: COORDINATION_STAGE_IDENTITIES.apply }], at: COORDINATION_AT },
    ...(state === 'stopped' ? { 'coord-c': { planId, gateId: 'gate-c', planRevision, planState, missing: [], at: COORDINATION_AT } } : {}),
  };
  const tasks: HubTask[] = [
    task('coord-owner', 'Plan the release', 'explore', 60),
    task('coord-a', 'Define filter contract', 'explore', 61),
    state === 'draft'
      ? task('coord-b', 'Implement saved filters', 'explore', 62)
      : {
        ...task('coord-b', 'Implement saved filters', 'explore', 62),
        // The real retained request the board and drawer must present as a hold.
        pendingTransition: { id: 'pending-b', fromColumnId: 'explore', columnId: 'propose', mode: 'run', status: 'waiting', origin: 'auto', text: 'Read the filter contract.', coordination: { planId, gateId: 'gate-b-propose', planRevision, planState, missing: [{ prerequisiteId: 'prereq-b-propose', taskId: 'coord-a', stageIdentity: COORDINATION_STAGE_IDENTITIES.propose }], at: COORDINATION_AT } },
      },
    task('coord-invalid', 'Remove the legacy filter fallback', 'propose', 63),
    task('coord-unconfirmed', 'Verify analytics reconciliation', 'apply', 64),
    task('coord-c', 'Refresh migration docs', 'explore', 65),
    task('coord-deferred', 'Backfill preference metadata', 'explore', 66),
    ...(options.scriptedHold === true ? [task('coord-scripted', 'Deliver the scripted report', 'explore', 67)] : []),
    ...Array.from({ length: 7 }, (_, index) => task('coord-member-' + index, 'Release checklist ' + index, 'explore', 70 + index)),
  ];
  return {
    tasks,
    plans: [plan],
    // The contract card proved an apply entry and later moved back, so that
    // milestone stays satisfied; the analytics card entered apply and its
    // delivery could not be confirmed.
    entries: [
      { entryId: 'entry-a-apply', taskId: 'coord-a', columnId: 'apply', stageIdentity: COORDINATION_STAGE_IDENTITIES.apply, enteredAt: COORDINATION_AT, at: COORDINATION_AT },
      { entryId: 'entry-unconfirmed', taskId: 'coord-unconfirmed', columnId: 'apply', stageIdentity: COORDINATION_STAGE_IDENTITIES.apply, enteredAt: COORDINATION_AT, at: COORDINATION_AT },
    ],
    releases: state === 'draft' ? [] : [
      { id: 'release-b-confirmed', planId, gateId: 'gate-b-propose', planRevision: 2, taskId: 'coord-b', columnId: 'propose', stageIdentity: COORDINATION_STAGE_IDENTITIES.propose, paragraph: 'The earlier saved-filter context that card B received.', outcome: 'confirmed', at: COORDINATION_AT, deliveredAt: COORDINATION_AT, sessionId: 's-coord-b' },
      { id: 'release-unconfirmed', planId, gateId: 'gate-unconfirmed', planRevision: 2, taskId: 'coord-unconfirmed', columnId: 'apply', stageIdentity: COORDINATION_STAGE_IDENTITIES.apply, paragraph: 'The analytics contract card B received on entry.', outcome: 'unconfirmed', at: COORDINATION_AT },
    ],
    ...(state === 'draft' ? {} : { holds }),
    ...(options.scriptedHold === true ? {
      scriptedHolds: {
        'coord-scripted': { planId, gateId: 'gate-scripted', planRevision, planState, missing: [{ prerequisiteId: 'prereq-scripted', taskId: 'coord-a', stageIdentity: COORDINATION_STAGE_IDENTITIES.propose }], at: COORDINATION_AT },
      },
    } : {}),
    // A draft plan has not started, so no creation waits for it to release a first execution.
    ...(state === 'draft' ? {} : {
      deferred: {
        'coord-deferred': { planId, mode: 'agent', columnId: 'explore', enteredAt: Date.parse(COORDINATION_AT), instruction: 'Backfill the preference metadata.', deliveryId: 'coord-deferred-delivery', status: 'held', at: COORDINATION_AT },
      },
    }),
  };
}

/**
 * A stopped plan whose pending authored revision rewrites one paragraph and removes
 * another gate, with one release frozen by a gate the plan no longer carries.
 */
export function coordinationPendingScenario(): CoordinationFixture {
  const fixture = coordinationScenario('stopped');
  const plan = structuredClone(fixture.plans[0]!) as CoordinationPlan;
  plan.gates = plan.gates
    .filter(gate => gate.id !== 'gate-b-apply')
    .map(gate => gate.id === 'gate-b-propose'
      ? { ...gate, unlockContext: 'Read the revised filter contract in card A before implementing the saved filters.' }
      : gate);
  return {
    ...fixture,
    plans: [plan],
    releases: [
      ...(fixture.releases ?? []),
      { id: 'release-removed-gate', planId: plan.id, gateId: 'gate-removed', planRevision: 1, taskId: 'coord-b', columnId: 'propose', stageIdentity: COORDINATION_STAGE_IDENTITIES.propose, paragraph: 'The retired rule froze this context before the gate was removed.', outcome: 'confirmed', at: COORDINATION_AT, deliveredAt: COORDINATION_AT },
    ],
  };
}

/** One active plan showing the wake drawer states: slots, woken, waiting, and finished. */
export function coordinationWakeScenario(): CoordinationFixture {
  const planId = 'wake-plan';
  const revision = 4;
  const gates: CoordinationGate[] = [
    { id: 'gate-waiting', taskId: 'wake-waiting', stage: coordinationStage('propose'), prerequisites: [], unlockContext: 'Waiting member will enter propose after a slot is free.' },
    // The held card waits for a milestone that its provider has not reached yet.
    { id: 'gate-held', taskId: 'wake-held-milestone', stage: coordinationStage('apply'), prerequisites: [coordinationPrerequisite('wake-prerequisite', 'wake-woken', 'propose')], unlockContext: 'Apply once the woken member has entered propose.' },
  ];
  // Two cards already sit in their destination while the plan holds their entry: one waits for a
  // milestone, one for a free slot. Neither counts a slot, and neither is a woken card.
  const members = ['wake-woken', 'wake-working', 'wake-waiting', 'wake-finished', 'wake-held-milestone', 'wake-held-slot'];
  const gatesCopy = (): CoordinationGate[] => structuredClone(gates);
  const plan: CoordinationPlan = {
    id: planId,
    ownerTaskId: 'coord-owner',
    boardId: 'board',
    projectId: 'p',
    state: 'active',
    revision,
    members,
    gates: gatesCopy(),
    finished: { 'wake-finished': COORDINATION_AT },
    lastActive: {
      revision,
      activatedAt: COORDINATION_AT,
      members: [...members],
      gates: gatesCopy(),
      activation: { id: 'activation-1', at: COORDINATION_AT, message: 'Begin your work.', maxParallel: 2 },
      wakes: [{
        taskId: 'wake-woken',
        at: COORDINATION_AT,
        gateIdsDelivered: [],
        stageAtWake: 'explore',
        confirmed: true,
        deliveredAt: COORDINATION_AT,
        sessionId: 's-wake-woken',
      }],
    },
    createdAt: COORDINATION_AT,
    updatedAt: COORDINATION_AT,
  };
  return {
    tasks: [
      task('coord-owner', 'Plan the release', 'explore', 60),
      task('wake-woken', 'Woken member', 'explore', 61),
      task('wake-working', 'Working member', 'propose', 62),
      task('wake-waiting', 'Waiting member', 'explore', 63),
      task('wake-finished', 'Finished member', 'explore', 64),
      heldTask('wake-held-milestone', 'Held on a milestone', 'apply', 65, { planId, gateId: 'gate-held', planRevision: revision, planState: 'active', missing: [{ prerequisiteId: 'wake-prerequisite', taskId: 'wake-woken', stageIdentity: COORDINATION_STAGE_IDENTITIES.propose }], at: COORDINATION_AT }),
      heldTask('wake-held-slot', 'Held for a slot', 'apply', 66, { planId, planRevision: revision, planState: 'active', missing: [], reason: 'waiting-for-slot', at: COORDINATION_AT }),
    ],
    plans: [plan],
    releases: [],
  };
}

/** The Delivery board's authored text: the same stage ids as the Harness board, named differently. */
const DELIVERY_BOARD_YAML = [
  'name: Delivery flow',
  'initial_column: explore',
  'columns:',
  '  - id: explore',
  '    label: Intake',
  '  - id: propose',
  '    label: Draft',
  '  - id: apply',
  '    label: Ship',
  '',
].join(String.fromCharCode(10));

/** The Delivery board's board-scoped stage identities; the ids are homonymous, the identities are not. */
export const DELIVERY_STAGE_IDENTITIES = { explore: 'delivery-explore-identity', propose: 'delivery-propose-identity', apply: 'delivery-apply-identity' } as const;

/**
 * Two boards and two projects in one plan. The owner and the held member live on the
 * Harness board; an unheld member, the milestone that hold waits for, and the second
 * project live on the Delivery board. Both boards name their stages `explore`,
 * `propose`, and `apply`, so only the board-scoped identity can tell the routes apart.
 * A member and a milestone the Hub cannot resolve prove the non-navigable case.
 */
export function coordinationCrossBoardScenario(): CoordinationFixture {
  const planId = 'cross-board-plan';
  const planRevision = 3;
  const deliveryBoard: Board = {
    id: 'delivery-board',
    name: 'Delivery board',
    workflowYaml: DELIVERY_BOARD_YAML,
    workflow: parseWorkflow(DELIVERY_BOARD_YAML),
    localStageIdentities: { ...DELIVERY_STAGE_IDENTITIES },
    createdAt: COORDINATION_AT,
    updatedAt: COORDINATION_AT,
  };
  const gates: CoordinationGate[] = [
    {
      id: 'gate-cross-propose',
      taskId: 'coord-b',
      stage: coordinationStage('propose'),
      prerequisites: [{ id: 'prereq-cross-ship', taskId: 'coord-remote-deliver', stage: { columnId: 'apply', stageIdentity: DELIVERY_STAGE_IDENTITIES.apply } }],
      unlockContext: 'Read the delivery checklist card D ships before starting the saved-filter work.',
    },
    {
      id: 'gate-cross-apply',
      taskId: 'coord-b',
      stage: coordinationStage('apply'),
      prerequisites: [{ id: 'prereq-cross-gone', taskId: 'coord-gone-delivery', stage: { columnId: 'apply', stageIdentity: DELIVERY_STAGE_IDENTITIES.apply } }],
      unlockContext: 'Check the delivery report card D ships before merging.',
    },
  ];
  const gatesCopy = (): CoordinationGate[] => structuredClone(gates);
  // `coord-foreign` belongs to no board of this Hub, so it must never be linked. The
  // gate-less checklist members make the overview long enough to scroll.
  const localMembers = Array.from({ length: 3 }, (_, index) => 'coord-local-member-' + index);
  const remoteMembers = Array.from({ length: 3 }, (_, index) => 'coord-remote-member-' + index);
  const members = ['coord-b', 'coord-remote', 'coord-foreign', ...localMembers, ...remoteMembers];
  const plan: CoordinationPlan = {
    id: planId,
    ownerTaskId: 'coord-owner',
    boardId: 'board',
    projectId: 'p',
    state: 'active',
    revision: planRevision,
    members,
    gates: gatesCopy(),
    lastActive: { revision: planRevision, activatedAt: COORDINATION_AT, members: [...members], gates: gatesCopy() },
    createdAt: COORDINATION_AT,
    updatedAt: COORDINATION_AT,
  };
  return {
    boards: [deliveryBoard],
    tasks: [
      task('coord-owner', 'Plan the release', 'explore', 60),
      task('coord-b', 'Implement saved filters', 'explore', 62),
      { ...task('coord-remote', 'Verify the remote checklist', 'explore', 10), boardId: 'delivery-board', projectId: 'p2' },
      { ...task('coord-remote-deliver', 'Ship the delivery checklist', 'propose', 11), boardId: 'delivery-board', projectId: 'p2' },
      ...localMembers.map((id, index) => task(id, 'Release checklist ' + (index + 1), ['explore', 'propose', 'apply'][index]!, 70 + index)),
      ...remoteMembers.map((id, index) => ({ ...task(id, 'Delivery checklist ' + (index + 1), ['explore', 'propose', 'apply'][index]!, 20 + index), boardId: 'delivery-board', projectId: 'p2' })),
    ],
    plans: [plan],
    holds: {
      'coord-b': { planId, gateId: 'gate-cross-propose', planRevision, planState: 'active', missing: [{ prerequisiteId: 'prereq-cross-ship', taskId: 'coord-remote-deliver', stageIdentity: DELIVERY_STAGE_IDENTITIES.apply }], at: COORDINATION_AT },
    },
    releases: [],
  };
}

const now = '2026-10-21T00:00:00Z';

/** A card already placed in its destination, with the plan holding the entry it is owed there. */
function heldTask(id: string, title: string, columnId: string, position: number, hold: NonNullable<HubTask['heldEntry']>['hold']): HubTask {
  const value = task(id, title, columnId, position);
  value.stageEntry = { id: 'entry-' + id, columnId, stageIdentity: columnId, enteredAt: COORDINATION_AT };
  value.heldEntry = { entryId: 'entry-' + id, columnId, hold, mode: 'move', since: COORDINATION_AT };
  return value;
}

function task(id: string, title: string, columnId: string, position: number): HubTask {
  return { id, boardId: 'board', projectId: 'p', title, description: 'Harness task', columnId, position, sessionIds: ['s-' + id], closedSessionIds: [], effectiveCwd: '/repo', worktree: null, operation: null, createdAt: '', updatedAt: '' };
}

export function createHarnessApi(options: HarnessOptions = {}): HarnessApi {
  const nextEnteredAt = createEnteredAtSource();
  const closedConversationTask = task('closed', 'Closed conversation task', 'apply', 42);
  closedConversationTask.sessionIds = ['s-closed', ...Array.from({ length: 11 }, (_, index) => 's-closed-hidden-' + index)];
  closedConversationTask.closedSessionIds = closedConversationTask.sessionIds.slice(1);
  const tasks: HubTask[] = [
    ...Array.from({ length: 12 }, (_, index) => task('long-' + index, 'Long column task ' + index, 'explore', index)),
    task('short', 'Short task', 'propose', 40),
    task('other', 'Other task', 'apply', 41),
    closedConversationTask,
    longTitleTask(),
    deleteTarget(),
    ...(options.boardDeletionFixtures === true ? [attachedDeleteTarget()] : []),
    failedDelete(),
    failedDeleteReturn(),
    ...(options.appearanceFixtures === true ? [failedSharedRemoval()] : []),
    failedCreate(),
    slowCreate(),
    ...(options.prepare === undefined ? [] : [firstExecutionTask(), blockedBindingTask()]),
  ];
  // The file scenario seeds one task with attachments, which is the only state the
  // Info section cannot reach from an empty fixture.
  if (options.taskFiles === true) {
    const withFiles = tasks.find(value => value.id === 'short')!;
    withFiles.attachments = [
      { id: 'att-1', name: 'monthly-reconciliation-output.csv', bytes: 1_482_112, origin: 'path' },
      { id: 'att-2', name: 'architecture-review.pdf', bytes: 289_402, origin: 'upload' },
      { id: 'att-3', name: 'run-log.txt', bytes: 4_318, origin: 'clipboard' },
    ];
  }
  // One task with a recorded flow, so the History section can render every kind of row.
  if (options.history !== undefined) {
    const short: TaskHistoryEntry[] = [
      { kind: 'created', at: '2026-11-11T09:00:00.000Z', columnId: 'explore' },
      { kind: 'stage', at: '2026-11-11T09:20:00.000Z', fromColumnId: 'explore', columnId: 'propose' },
      { kind: 'auto-mode', at: '2026-11-11T09:40:00.000Z', action: 'paused', reason: 'turn-error', message: 'Rate limited.' },
      { kind: 'worktree', at: '2026-11-11T10:00:00.000Z', action: 'created', path: '/worktrees/harness', branch: 'task/harness' },
    ];
    // A long record proves the section scrolls and withholds nothing behind a control.
    const base = Date.parse('2026-11-11T08:00:00.000Z');
    const long: TaskHistoryEntry[] = Array.from({ length: 41 }, (_, index): TaskHistoryEntry => {
      const at = new Date(base + index * 60_000).toISOString();
      if (index === 0) return { kind: 'created', at, columnId: 'explore' };
      if (index % 2 === 1) return { kind: 'stage', at, fromColumnId: index % 4 === 1 ? 'explore' : 'propose', columnId: index % 4 === 1 ? 'propose' : 'explore' };
      return { kind: 'auto-mode', at, action: index % 4 === 0 ? 'paused' : 'resumed', ...(index % 4 === 0 ? { reason: 'turn-error' } : {}) };
    });
    tasks.find(value => value.id === 'long-0')!.history = options.history === 'long' ? long : short;
  }
  const attention: KanbanSnapshot['attention'] = options.attention ? {
    'long-0': { running: true, background: [], unread: false, awaitingReply: false, failed: false, pending: NO_PENDING_USER_WORK },
    'long-1': { running: false, background: [{ kind: 'job', label: 'Run tests' }], unread: false, awaitingReply: false, failed: false, pending: NO_PENDING_USER_WORK },
    'long-2': { running: true, background: [{ kind: 'schedule', label: 'Wake later' }], unread: false, awaitingReply: false, failed: false, pending: NO_PENDING_USER_WORK },
    'long-3': { running: false, background: [{ kind: 'job', label: 'Run tests' }, { kind: 'schedule', label: 'Wake later' }], unread: true, awaitingReply: true, failed: true, pending: NO_PENDING_USER_WORK },
  } : {};
  // One card per attention state, so each surface is visible on its own. The first four
  // tasks carry the states; the rest stay quiet.
  if (options.presence) {
    const state = (overrides: Partial<KanbanSnapshot['attention'][string]>) => ({ running: false, background: [], unread: false, awaitingReply: false, failed: false, pending: NO_PENDING_USER_WORK, ...overrides });
    attention['long-0'] = state({ running: true });
    attention['long-1'] = state({ unread: true });
    attention['long-2'] = state({ awaitingReply: true });
    attention['long-3'] = state({ failed: true, unread: true });
    // Every painted card also carries status text, so contrast is measurable on each surface.
    for (const id of ['long-0', 'long-1', 'long-2', 'long-3']) {
      const card = tasks.find(value => value.id === id);
      if (card) card.pendingTransition = { id: 'presence-' + id, fromColumnId: 'explore', columnId: 'propose', mode: 'move', status: 'waiting' };
    }
  }
  const conversationAttention: KanbanSnapshot['conversationAttention'] = options.attention ? {
    's-long-0': attention['long-0']!, 's-long-1': attention['long-1']!, 's-long-2': { running: true, background: [{ kind: 'schedule', label: 'Wake later' }], unread: false, awaitingReply: false, failed: false, pending: NO_PENDING_USER_WORK }, 's-long-3': attention['long-3']!,
  } : {};
  // The drawer-tabs scenario needs several conversations on one task, each with its own
  // execution and attention facts, plus one closed conversation behind the menu.
  if (options.drawerTabs) {
    const target = tasks.find(value => value.id === 'long-0')!;
    target.sessionIds = ['s-long-0', 's-long-1', 's-long-2', 's-long-3', 's-long-closed'];
    target.closedSessionIds = ['s-long-closed'];
    const state = (overrides: Partial<KanbanSnapshot['attention'][string]>): KanbanSnapshot['attention'][string] => ({ running: false, background: [], unread: false, awaitingReply: false, failed: false, pending: NO_PENDING_USER_WORK, ...overrides });
    conversationAttention['s-long-0'] = state({ unread: true });
    conversationAttention['s-long-1'] = state({ running: true });
    conversationAttention['s-long-2'] = state({ running: true, unread: true });
    conversationAttention['s-long-3'] = state({ background: [{ kind: 'job', label: 'Run tests' }] });
    conversationAttention['s-long-closed'] = state({ unread: true });
    attention['long-0'] = state({ running: true, unread: true });
  }
  // The auto-mode scenario also holds one task on pending user work, so the chip's
  // held state is exercised against the real components. The control reads the
  // task-level attention, which the host aggregates from every conversation.
  if (options.auto) {
    const held: KanbanSnapshot['attention'][string] = { running: false, background: [], unread: false, awaitingReply: false, failed: false, pending: pendingUserWork(['queued-prompt'], 1) };
    attention['other'] = held;
    conversationAttention['s-other'] = held;
  }
  // The idle scenario strips every piece of in-flight work, so the stage editor's
  // identifier field is exercised in the state that allows a rename.
  if (options.idle) for (const value of tasks) {
    value.operation = null;
    delete value.autoMode;
    delete value.pendingTransition;
    if (value.worktree !== null && value.worktree.status !== 'ready') value.worktree = null;
  }
  const shortTask = tasks.find(value => value.id === 'short')!;
  // The appearance scenario needs one card that is both painted and carries status text,
  // so the contrast of the status region is measured on the surface it actually sits on.
  if (options.pending) {
    shortTask.pendingTransition = { id: 'pending-short', fromColumnId: 'propose', columnId: 'apply', mode: 'move', status: 'waiting' };
    const pendingShort: KanbanSnapshot['attention'][string] = { running: false, background: [], unread: true, awaitingReply: false, failed: false, pending: NO_PENDING_USER_WORK };
    attention['short'] = pendingShort;
    conversationAttention['s-short'] = pendingShort;
  }
  if (options.auto) {
    tasks.find(value => value.id === 'long-0')!.autoMode = { enabled: true };
    tasks.find(value => value.id === 'other')!.autoMode = { enabled: true };
    tasks.find(value => value.id === 'long-1')!.autoMode = { enabled: true, pause: { reason: 'turn-error', at: now } };
    const failed = tasks.find(value => value.id === 'long-2')!;
    failed.autoMode = { enabled: true };
    failed.pendingTransition = { id: 'auto-failed', fromColumnId: 'explore', columnId: 'propose', mode: 'run', text: 'Plan this task.', sessionId: 's-long-2', status: 'failed', origin: 'auto', error: { code: 'SEND_FAILED', message: 'The instruction could not be sent.' } };
    shortTask.autoMode = { enabled: true };
    shortTask.pendingTransition = { id: 'auto-short', fromColumnId: 'propose', columnId: 'apply', mode: 'run', text: 'Plan this task.', sessionId: 's-short', status: 'waiting', origin: 'auto' };
  }
  // A transition the agent declared: it is not a confirmed action and is named for
  // what it is, on a card whose auto mode stays off.
  if (options.declared || options.declaredFailed) {
    shortTask.pendingTransition = {
      id: 'declared-short', fromColumnId: 'propose', columnId: 'apply', mode: 'run', text: 'Plan this task.', sessionId: 's-short', origin: 'agent',
      reason: 'The plan is ready for review.',
      ...(options.declaredFailed
        ? { status: 'failed' as const, error: { code: 'SEND_FAILED', message: 'The instruction could not be admitted.' } }
        : { status: 'waiting' as const }),
    };
  }
  // A pause the agent requested, alone and beside a diagnostic pause, so the card
  // and the control present both records.
  if (options.agentPause) {
    tasks.find(value => value.id === 'long-0')!.autoMode = { enabled: true, hold: { reason: 'Review the diff', at: now } };
    tasks.find(value => value.id === 'long-3')!.autoMode = { enabled: true, hold: { reason: 'Review the diff', at: now }, pause: { reason: 'turn-error', at: now } };
  }
  const hub: HubState = {
    id: 'hub', name: 'Harness Hub', revision: 1,
    projects: [
      { id: 'p', projectKey: 'p', name: 'Project', projectPath: '/repo', gitRootPath: '/repo', defaultBranch: 'main' },
      { id: 'p2', projectKey: 'p2', name: 'A very long project name that must truncate inside the card', projectPath: '/repo/long', gitRootPath: '/repo', defaultBranch: 'main' },
    ],
boards: [{ id: 'board', name: 'Harness board', workflowYaml: workflowYaml(options.restricted, options.prepare !== undefined, options.restrictedNext), workflow: { name: 'Harness flow', initialColumnId: 'explore', columns: [{ id: 'explore', name: 'Explore', ...(options.initialInstruction ? { onEnterPrompt: 'Start the task.' } : {}), ...(options.restrictedNext ? { allowedTransitions: transitions('apply') } : options.restricted ? { allowedTransitions: transitions('propose') } : {}) }, { id: 'propose', name: 'Propose', ...(options.restricted ? {} : { onEnterPrompt: 'Plan this task.' }) }, { id: 'apply', name: 'Apply', ...(options.prepare === undefined ? {} : { onEnterPrompt: 'Apply the plan.' }) }], groups: [{ id: 'planning', name: 'Planning', columnIds: ['explore', 'propose'] }] }, createdAt: now, updatedAt: now }],
    tasks, notes: options.notes ? [
      { id: 'n1', taskId: 'short', content: 'Design note with **bold** text', tags: ['design'], createdAt: now, updatedAt: now },
      { id: 'n2', taskId: 'short', content: 'Todo note', tags: ['todo'], createdAt: now, updatedAt: now },
    ] satisfies Note[] : [], createdAt: now, updatedAt: now,
  };
  if (options.projectPolicy !== undefined) for (const project of hub.projects) project.worktreePolicy = options.projectPolicy;
  if (options.coordination !== undefined) {
    const fixture = options.coordination;
    // A plan can span boards: each extra board keeps its own stage identities, so a
    // homonymous stage id resolves to the stage the plan actually names.
    for (const extra of fixture.boards ?? []) hub.boards.push(structuredClone(extra) as Board);
    for (const extra of fixture.tasks ?? []) hub.tasks.push(structuredClone(extra) as HubTask);
    // Gates resolve against stable stage identities, never against a reusable label.
    hub.boards[0]!.localStageIdentities = { ...COORDINATION_STAGE_IDENTITIES };
    hub.coordination = {
      plans: structuredClone([...fixture.plans]) as CoordinationPlan[],
      entries: structuredClone([...(fixture.entries ?? [])]) as CoordinationEntryFact[],
      releases: structuredClone([...(fixture.releases ?? [])]) as CoordinationRelease[],
    };
    for (const [taskId, hold] of Object.entries(fixture.holds ?? {})) {
      const target = hub.tasks.find(value => value.id === taskId);
      if (target === undefined) continue;
      const gate = hub.coordination.plans.flatMap(plan => plan.gates).find(value => value.id === hold.gateId);
      target.pendingTransition = {
        id: 'coordination-hold-' + taskId,
        fromColumnId: target.columnId,
        columnId: gate?.stage.columnId ?? target.columnId,
        mode: 'move',
        status: 'waiting',
        origin: 'auto',
        coordination: structuredClone(hold),
      };
    }
    for (const [taskId, hold] of Object.entries(fixture.scriptedHolds ?? {})) {
      const target = hub.tasks.find(value => value.id === taskId);
      if (target === undefined) continue;
      target.scripted = {
        entryId: 'entry-' + taskId,
        executionId: 'execution-' + taskId,
        stageIdentity: COORDINATION_STAGE_IDENTITIES[target.columnId as keyof typeof COORDINATION_STAGE_IDENTITIES] ?? COORDINATION_STAGE_IDENTITIES.explore,
        definition: { language: 'bash', code: 'echo report', directory: 'task', exits: { passed: 'apply' } },
        phase: 'delivering',
        startedAt: COORDINATION_AT,
        attempt: 1,
        restartCount: 0,
        hold: { code: 'coordination-gate', at: COORDINATION_AT, coordination: structuredClone(hold) } satisfies ScriptedHold,
      };
    }
    for (const [taskId, deferred] of Object.entries(fixture.deferred ?? {})) {
      const target = hub.tasks.find(value => value.id === taskId);
      if (target !== undefined) target.deferredFirstStart = structuredClone(deferred);
    }
  }
  if (options.recorded) {
    // A branch the model routed explicitly: Explore configures two targets and the
    // task records the second, so both the automatic and manual paths follow it.
    hub.boards[0]!.workflow.columns.find(column => column.id === 'explore')!.allowedTransitions = transitions('propose', 'apply');
    const routed = hub.tasks.find(task => task.id === 'long-0')!;
    routed.autoMode = { enabled: true };
    routed.recordedTransition = { fromColumnId: 'explore', columnId: 'apply', at: now };
  }
  if (options.staleRoute) {
    // A recording whose target the workflow no longer configures: the automatic
    // advance pauses and the drawer's next-stage action refuses.
    hub.boards[0]!.workflow.columns.find(column => column.id === 'explore')!.allowedTransitions = transitions('propose', 'apply');
    const routed = hub.tasks.find(task => task.id === 'long-0')!;
    routed.autoMode = { enabled: true };
    routed.recordedTransition = { fromColumnId: 'explore', columnId: 'done', at: now };
  }
  if (options.schedules !== undefined) hub.schedules = structuredClone(options.schedules);
  if (options.boardModel !== undefined) {
    // The board names a default model, exactly as the workflow control writes it.
    const board = hub.boards[0]!;
    board.workflowYaml = writeBoardModelField(board.workflowYaml, options.boardModel.model);
    board.workflow = parseWorkflow(board.workflowYaml);
  }
  if (options.boardPreset !== undefined) {
    const board = hub.boards[0]!;
    board.workflowYaml = writeBoardAgentPresetField(board.workflowYaml, options.boardPreset);
    board.workflow = parseWorkflow(board.workflowYaml);
  }
  if (options.extraProject) hub.projects.push({ id: 'p3', projectKey: 'p3', name: 'Relocation-only project', projectPath: '/repo/free', gitRootPath: '/repo', defaultBranch: 'main' });
  if (options.projectAdoption) {
    // A board received from the team names identities this Hub does not answer: one is
    // still awaiting adoption and one was ignored, exactly as a checked project looks.
    hub.projects[0]!.publishedKey = 'team-api';
    hub.projects.push({ id: 'p-awaiting', projectKey: 'team-planning', name: 'Team planning', origin: 'published' });
    hub.projects.push({ id: 'p-ignored', projectKey: 'team-management', name: 'Team management', origin: 'published', dismissed: true });
    hub.boards[0]!.allowedProjectKeys = ['team-api', 'team-planning', 'team-management'];
  }
  options.relocation?.forEach((state, index) => {
    const project = hub.projects[index];
    if (!project || state === null || state === undefined) return;
    project.operation = {
      id: 'relocation-' + project.id,
      request: { from: { projectPath: requireProjectPath(project), gitRootPath: project.gitRootPath }, to: { name: project.name, projectPath: '/moved/' + project.id, gitRootPath: '/moved' } },
      phase: state,
      migratedSessionIds: [],
      started: state !== 'waiting',
      createdAt: now,
      ...(state === 'failed' ? { error: { code: 'DIRECTORY_SWITCH_FAILED', message: 'A conversation directory could not be changed.' } } : {}),
    };
  });
  const settings = { revision: 1, worktreeBasePath: '/worktrees' };
  const raw: KanbanSnapshot = { sequence: 1, stateRevision: 1, attention, conversationAttention, ...(options.conversationObservations === undefined ? {} : { conversationObservations: options.conversationObservations }), sharing: options.sharing ?? {}, ...(options.retained === undefined ? {} : { retainedCheckouts: options.retained }), ...(options.scheduleRuntime === undefined ? {} : { scheduleRuntime: { hub: options.scheduleRuntime } }), state: { hubs: [hub], settings } };
  if (options.scripted) {
    const column = hub.boards[0]!.workflow.columns[0]!;
    const parameters = options.scriptedManyParameters === true
      ? [{ name: 'pipeline', description: 'CI workflow' }, ...Array.from({ length: 7 }, (_, index) => ({ name: 'extra' + index, description: 'Extra parameter ' + index }))]
      : [{ name: 'pipeline', description: 'CI workflow' }];
    const parameterValues = Object.fromEntries(parameters.map((parameter, index) => [parameter.name, index === 0 ? 'ci-main' : 'value-' + index]));
    const script = { language: 'typescript' as const, code: 'await tools.bash({command: "sleep 1"});\nreturn { exit: "passed", message: "CI passed" };', directory: 'task' as const, env: ['CI_TOKEN'], params: parameters, exits: { passed: 'propose', cached: 'propose', error: 'apply' } };
    const updated = updateStage({ text: hub.boards[0]!.workflowYaml, stageId: column.id, patch: { scripted: script, allowedTransitions: null, onEnterPrompt: null } });
    hub.boards[0]!.workflowYaml = updated.text; hub.boards[0]!.workflow = parseWorkflow(updated.text);
    const scriptTask = tasks.find(task => task.id === 'long-0')!;
    scriptTask.sessionIds = []; scriptTask.stageEntry = { id: 'script-entry', columnId: 'explore', stageIdentity: 'stable-wait', enteredAt: now };
    // The failure vocabulary a real settled run stores: origin, attempts and the guard facts.
    const guard = { admission: 'not-admitted' as const, exitCode: 125, signal: null, timedOut: false, aborted: false, elapsedMs: 10_012, stdoutBytes: 0, stdoutHead: '', stderrBytes: 0, stderrTail: '' };
    const diagnosticGuard = { ...guard, admission: 'started' as const, stderrBytes: 53, stderrTail: 'NATIVE_LIFETIME_UNCLEAN: Owned processes survived cleanup.' };
    const failure = options.scripted === 'failed' && options.scriptedFailure === 'infrastructure'
      ? { code: 'BASH_PROTOCOL', message: 'Infrastructure failure: The isolated Bash guard returned no result and no diagnostic output (exit status 125). (3 attempts) Detail: the task History.', details: { origin: 'infrastructure', attempts: [1, 2, 3].map(attempt => ({ attempt, code: 'BASH_PROTOCOL', guard })), guard } }
      : options.scripted === 'failed' && options.scriptedFailure === 'diagnostic'
        ? { code: 'BASH_PROTOCOL', message: 'Infrastructure failure: The isolated Bash guard could not prove that the command process tree was stopped. (2 attempts) Detail: the task History.', details: { origin: 'infrastructure', attempts: [1, 2].map(attempt => ({ attempt, code: 'BASH_PROTOCOL', guard: diagnosticGuard })), guard: diagnosticGuard, cause: { code: 'TYPESCRIPT_EXCEPTION', message: 'Error: the guard left no result' } } }
        : undefined;
    if (failure !== undefined) scriptTask.history = [{ kind: 'scripted-execution', at: now, columnId: 'explore', executionId: 'script-run', outcome: 'failed', error: failure }];
    raw.scripted = { 'long-0': { entryId: 'script-entry', executionId: 'script-run', phase: options.scripted, startedAt: now, attempt: 1, restartCount: 1, fingerprint: 'synthetic-captured-version', savedVersionChanged: false, parameters: parameterValues, ...(options.scriptedDelivery === undefined ? {} : { deliveryStatus: options.scriptedDelivery }), ...(options.scripted === 'result-ready' && options.scriptedHold !== undefined ? { hold: options.scriptedHold === 'job' ? { code: 'background-work' as const, at: now, background: [{ kind: 'job' as const, id: 'bash-1', label: 'find the home directory' }] } : { code: 'pending-user-work' as const, at: now, pending: ['approval' as const] } } : {}), ...(options.scriptedDelivery !== undefined || options.scripted === 'result-ready' ? { exit: 'passed', message: 'CI passed' } : {}), ...(failure === undefined ? {} : { error: failure }), ...(failure !== undefined || !(options.scripted === 'failed' && options.scriptedRefusal) ? {} : { error: { code: 'PARAMETERS_REQUIRED', message: 'Missing required parameter: pipeline. Edit the entry parameters before Play.' } }) } };
  }
  const configured = new Set<string>();
  const approvedAuthoring = new Set<string>();
  let value = withLegacy(raw);
  if ((options.hubs ?? 1) > 1) value.state.hubs.push({ id: 'hub-2', name: 'Second Hub', revision: 0, projects: [], boards: [], tasks: [], notes: [], createdAt: now, updatedAt: now });
  const listeners = new Set<(snapshot: TestSnapshot) => void>();
  const commands: Command[] = [];
  const sharingCommands: SharingCommand[] = [];
  const driveRoot = '/Users/member/Library/CloudStorage/GoogleDrive-member@example.test';
  const driveDiscovery: DriveDiscoveryView = options.drive === 'app-missing'
    ? { state: 'app-missing', locations: [] }
    : options.drive === 'unsupported'
      ? { state: 'unsupported', locations: [] }
      : options.drive === 'empty'
        ? { state: 'empty', locations: [] }
        : { state: 'ready', locations: [{ id: driveRoot, rootPath: driveRoot, kind: 'account', status: 'available', account: 'member@example.test' }] };
  function drivePage(request: LocalDriveRequest): LocalDriveResult {
    if (request.action === 'roots') return { action: 'roots', discovery: driveDiscovery };
    const atRoot = request.path === driveRoot;
    const name = request.path.split('/').pop() ?? '';
    const entries = atRoot
      ? [{ name: 'Meu Drive', path: driveRoot + '/Meu Drive', group: { id: 'my-drive' as const, label: 'My Drive' } }, { name: 'Drives compartilhados', path: driveRoot + '/Drives compartilhados', group: { id: 'shared-drives' as const, label: 'Shared drives' } }]
      : name === 'Meu Drive'
        ? [{ name: 'Projetos', path: request.path + '/Projetos' }, { name: 'Time', path: request.path + '/Time' }]
        : name === 'Drives compartilhados'
          ? [{ name: 'Design', path: request.path + '/Design' }]
          : name === 'Projetos'
            ? [{ name: 'Website', path: request.path + '/Website' }]
            : [];
    const page: DriveBrowseView = { rootId: driveRoot, path: request.path, parent: atRoot ? null : request.path.slice(0, request.path.lastIndexOf('/')), entries, hasDocument: name === 'Projetos', truncated: false, shown: entries.length };
    return { action: 'list', page };
  }
  function localDriveSharing(pathValue: string, status: 'preview' | 'published'): HubSharingView {
    const folder = pathValue.slice(pathValue.lastIndexOf('/') + 1);
    return {
      status, provider: 'google-drive-local', providerLabel: 'Google Drive Local', supportsFiles: true, address: 'member@example.test / ' + folder,
      intervalMinutes: 1, lastSyncedAt: '2026-10-21T00:05:00Z',
      drafts: 0, updates: 0, conflicts: 0, syncing: false,
      boards: [{ boardId: 'board', key: 'harness-board', name: 'Harness board', state: 'in-sync', bound: true, draft: false }],
      incoming: [], pendingRemovals: [], removed: [], blockers: [],
      ...(status === 'preview' ? { preview: { publishedBoards: 1, localBoards: 1 }, boards: [{ boardId: 'board', key: 'harness-board', name: 'Harness board', state: 'draft' as const, bound: true, draft: true }] } : {}),
    };
  }
  if (options.persist) { try { const stored = sessionStorage.getItem('dsh-kanban.harness'); if (stored) value = withLegacy(JSON.parse(stored) as KanbanSnapshot); } catch { /* storage is optional */ } }
  const publish = () => { value = withLegacy(clone(value)); value.sequence++; if (options.persist) { try { sessionStorage.setItem('dsh-kanban.harness', JSON.stringify(value)); } catch { /* storage is optional */ } } const copy = withLegacy(clone(value)); for (const listener of listeners) listener(copy); return withLegacy(clone(value)); };
  const api: ClientApi = {
    snapshot: async () => withLegacy(clone(value)),
    scriptedReview: async (request: { boardId: string; stageId: string; taskId?: string }) => {
      const board = value.state.hubs.flatMap(hub => hub.boards).find(item => item.id === request.boardId) ?? value.state.hubs[0]!.boards[0]!;
      const column = board.workflow.columns.find(item => item.id === request.stageId) ?? board.workflow.columns[0]!;
      const script = column.scripted!;
      const taskValue = request.taskId === undefined ? undefined : value.state.hubs.flatMap(hub => hub.tasks).find(item => item.id === request.taskId);
      const stageIdentity = taskValue?.stageEntry?.stageIdentity ?? board.localStageIdentities?.[column.id] ?? column.key ?? 'harness-stage';
      const summary = request.taskId === undefined ? undefined : value.scripted?.[request.taskId];
      const authoredFingerprint = 'authored-' + JSON.stringify({ language: script.language, file: script.file, code: script.code, directory: script.directory, env: script.env ?? [], params: (script.params ?? []).map(parameter => parameter.name), exits: script.exits });
      const fingerprint = summary?.fingerprint ?? authoredFingerprint;
      const authoringKey = board.id + ':' + column.id + ':' + fingerprint;
      const approval = request.taskId !== undefined
        ? (summary?.phase === 'awaiting-trust' ? 'required' as const : 'approved' as const)
        : (approvedAuthoring.has(authoringKey) ? 'approved' as const : 'required' as const);
      return {
        stage: { boardId: board.id, stageId: column.id, stageIdentity, name: column.name },
        version: { fingerprint, stageGeneration: 'synthetic-stage-generation', captured: summary !== undefined, directoryDependent: false },
        code: script.code!, language: script.language, directory: script.directory, exits: script.exits, env: script.env ?? [], params: script.params ?? [],
        source: script.file === undefined ? { kind: 'inline' as const } : { kind: 'file' as const, reference: script.file },
        approval,
        waitingCards: summary?.phase === 'awaiting-trust' ? 1 : 0,
        ...(request.taskId === undefined || summary === undefined ? {} : { captured: { taskId: request.taskId, entryId: summary.entryId, executionDirectory: '/isolated/project' } }),
      };
    },
    scriptedVariables: async taskId => {
      const script = value.state.workflow.columns[0]!.scripted!;
      return { env: script.env ?? [], variables: (script.env ?? []).map(name => ({ name, configured: configured.has(name) })) };
    },
    command: async (command: Command) => {
      commands.push(structuredClone(command));
      if (command.type === 'task.scriptedVariable') { if (command.value === undefined) configured.delete(command.name); else configured.add(command.name); }
      if (command.type === 'task.scriptedParameters') { const summary = value.scripted?.[command.taskId]; if (summary) summary.parameters = structuredClone(command.values); }
      if (command.type === 'task.scriptedRetryDelivery') { const summary = value.scripted?.[command.taskId]; if (summary) { summary.phase = 'result-ready'; summary.deliveryStatus = 'pending'; } }
      if (command.type === 'task.scriptedCancelJob') { const summary = value.scripted?.[command.taskId]; if (summary) { delete summary.hold; } }
      if (command.type === 'task.scriptedRunAgain') {
        const summary = value.scripted?.[command.taskId];
        if (summary) { summary.phase = 'active'; summary.executionId = 'script-run-again'; delete summary.error; delete summary.exit; delete summary.message; delete summary.deliveryStatus; delete summary.hold; }
      }
      if (command.type === 'task.scriptedStop' || command.type === 'task.scriptedPlay' || command.type === 'task.scriptedApprove') {
        const summary = value.scripted?.[command.taskId];
        if (summary) {
          const delivers = command.type === 'task.scriptedPlay' && summary.exit !== undefined && summary.deliveryStatus !== 'accepted';
          summary.phase = command.type === 'task.scriptedStop' ? 'stopped' : delivers ? 'result-ready' : 'active';
          if (delivers) { summary.deliveryStatus = 'pending'; delete summary.hold; }
          if (command.type === 'task.scriptedPlay' && !delivers) { summary.executionId = 'script-run-play'; delete summary.error; }
        }
      }
      if (command.type === 'board.scriptedApprove') {
        const summary = command.taskId === undefined ? undefined : value.scripted?.[command.taskId];
        if (summary) { summary.phase = 'active'; delete summary.error; }
        else if (command.taskId === undefined) approvedAuthoring.add(command.boardId + ':' + command.stageId + ':' + command.fingerprint);
      }
      const firstHub = value.state.hubs[0]!; const firstBoard = firstHub.boards[0]!;
      let receipt: KanbanSnapshot['commandReceipt'];
      if (command.type === 'board.workflow.save') { const hub = value.state.hubs.find(item => item.id === command.hubId); const board = hub?.boards.find(item => item.id === command.boardId); if (board) { board.workflowYaml = command.yaml; board.workflow = parseWorkflow(command.yaml); if (hub) hub.revision += 1; } }
      if (command.type === 'board.stage.update') {
        if (options.stageUpdateFailure) throw { code: 'REVISION_CONFLICT', message: 'The Hub changed while the stage edit was open.' };
        const hub = value.state.hubs.find(item => item.id === command.hubId);
        const board = hub?.boards.find(item => item.id === command.boardId);
        if (hub && command.expectedRevision !== undefined && command.expectedRevision !== hub.revision) throw { code: 'REVISION_CONFLICT', message: 'Hub state has changed since this revision.' };
        if (hub && board) {
          // The fake runs the same domain operation the host runs, so a UI save test
          // observes the text, the parse, and the task migration the host would store.
          const result = updateStage({ text: board.workflowYaml, stageId: command.stageId, patch: command.patch });
          if (result.renamedFrom !== undefined && result.renamedTo !== undefined) for (const task of hub.tasks) renameTaskStage(task, result.renamedFrom, result.renamedTo);
          board.workflowYaml = result.text;
          board.workflow = parseWorkflow(result.text);
          hub.revision += 1;
        }
      }
      if (command.type === 'retainedCheckout.dismiss') {
        value.retainedCheckouts = value.retainedCheckouts?.filter(entry => !command.paths.includes(entry.path));
      }
      if (command.type === 'task.edit') {
        const task = value.state.hubs.flatMap(hub => hub.tasks).find(item => item.id === command.taskId);
        if (task) {
          if (command.title !== undefined) task.title = command.title;
          if (command.description !== undefined) task.description = command.description;
          // The host stores supplied bytes and records them on the task in one operation,
          // so the surface re-renders from the snapshot exactly as it does against it.
          const added = (command.attachmentUploads ?? []).map((upload, index) => ({ id: 'att-added-' + commands.length + '-' + index, name: upload.name, bytes: Math.floor((upload.data.length * 3) / 4), origin: upload.origin }));
          if (added.length > 0) task.attachments = [...(task.attachments ?? []), ...added];
          if ((command.removeAttachmentIds ?? []).length > 0) task.attachments = (task.attachments ?? []).filter(attachment => !(command.removeAttachmentIds ?? []).includes(attachment.id));
        }
      }
      if (command.type === 'task.move') {
        const task = value.state.hubs.flatMap(hub => hub.tasks).find(item => item.id === command.taskId);
        const hub = task ? value.state.hubs.find(item => item.tasks.some(candidate => candidate.id === task.id)) : undefined;
        const board = task && hub ? hub.boards.find(item => item.id === task.boardId) : undefined;
        if (task && hub && board) applyMove({ schemaVersion: 2, revision: hub.revision, workflowYaml: board.workflowYaml, workflow: board.workflow, projects: hub.projects, tasks: hub.tasks, notes: hub.notes }, command.taskId, command.columnId, command.beforeTaskId, nextEnteredAt);
      }
      if (command.type === 'task.runInstruction') {
        if (options.runFailure) throw { code: 'SEND_FAILED', message: 'The instruction could not be sent.' };
        const task = value.state.hubs.flatMap(hub => hub.tasks).find(item => item.id === command.taskId);
        const hub = task ? value.state.hubs.find(item => item.tasks.some(candidate => candidate.id === task.id)) : undefined;
        const board = task && hub ? hub.boards.find(item => item.id === task.boardId) : undefined;
        if (task && hub && board) {
          const result = applyRunInstruction({ schemaVersion: 2, revision: hub.revision, workflowYaml: board.workflowYaml, workflow: board.workflow, projects: hub.projects, tasks: hub.tasks, notes: hub.notes }, command);
          if (!result.ok) throw { code: result.code, message: result.message };
        }
      }
      if (command.type === 'operation.dismiss') {
        const task = value.state.hubs.flatMap(hub => hub.tasks).find(item => item.id === command.taskId);
        if (task?.pendingTransition?.origin === 'auto' && task.pendingTransition.status === 'failed') delete task.pendingTransition;
      }
      if (command.type === 'task.autoMode') {
        const task = value.state.hubs.flatMap(hub => hub.tasks).find(item => item.id === command.taskId);
        if (task) { if (command.enabled) task.autoMode = { enabled: true }; else delete task.autoMode; }
      }
      if (command.type === 'task.pause') {
        const task = value.state.hubs.flatMap(hub => hub.tasks).find(item => item.id === command.taskId);
        if (task?.autoMode?.enabled === true) task.autoMode.hold = { reason: command.reason, at: now };
      }
      if (command.type === 'task.resume') {
        const task = value.state.hubs.flatMap(hub => hub.tasks).find(item => item.id === command.taskId);
        if (task?.autoMode !== undefined) delete task.autoMode.hold;
      }
      if (command.type === 'task.create') {
        const id = 't-created-' + commands.length;
        const created = { ...task(id, command.title, firstBoard.workflow.initialColumnId, 0), projectId: command.projectId, boardId: firstBoard.id, description: command.description, sessionIds: [], ...(command.autoMode === true ? { autoMode: { enabled: true } } : {}) };
        applyInitialEntry({ schemaVersion: 2, revision: firstHub.revision, workflowYaml: firstBoard.workflowYaml, workflow: firstBoard.workflow, projects: firstHub.projects, tasks: firstHub.tasks, notes: firstHub.notes }, created, nextEnteredAt);
        firstHub.tasks.push(created);
        receipt = { kind: 'task', id };
      }
      if (command.type === 'worktree.create') { const task = firstHub.tasks.find(item => item.id === command.taskId); if (task) { const path = command.path ?? '/worktrees/derived'; task.worktree = { path, branch: command.branchName ?? 'derived', owned: true, status: 'ready' }; task.effectiveCwd = path; } }
      if (command.type === 'worktree.dismiss') { const task = firstHub.tasks.find(item => item.id === command.taskId); if (task) task.worktreeDismissed = true; }
      if (command.type === 'conversation.create') {
        const task = value.state.hubs.flatMap(item => item.tasks).find(item => item.id === command.taskId);
        if (task) { const id = 's-created-' + task.sessionIds.length + '-' + commands.length; task.sessionIds.push(id); receipt = { kind: 'conversation', id, ...(options.boardModel?.fallback === undefined ? {} : { model: structuredClone(options.boardModel.fallback) }), ...(options.conversationPreset === undefined ? {} : { preset: structuredClone(options.conversationPreset) }) }; }
      }
      if (command.type === 'note.save') {
        const task = value.state.hubs.flatMap(hub => hub.tasks).find(item => item.id === command.taskId);
        const hub = task ? value.state.hubs.find(item => item.tasks.some(candidate => candidate.id === task.id)) : undefined;
        const current = command.noteId ? hub?.notes.find(item => item.id === command.noteId) : undefined;
        if (hub !== undefined && current !== undefined) {
          if (command.content !== undefined) current.content = command.content;
          if (command.tags !== undefined) { if (command.tags.length === 0) delete current.tags; else current.tags = [...command.tags]; }
        } else if (hub !== undefined && task !== undefined) {
          const id = 'note-' + (commands.length + 1);
          hub.notes.push({ id, taskId: task.id, content: command.content ?? '', ...(command.tags !== undefined && command.tags.length > 0 ? { tags: [...command.tags] } : {}), createdAt: now, updatedAt: now });
          receipt = { kind: 'note', id };
        }
      }
      if (command.type === 'schedule.save') {
        const hub = value.state.hubs.find(item => item.id === command.hubId);
        if (hub) {
          const current = command.scheduleId === undefined ? undefined : (hub.schedules ?? []).find(item => item.id === command.scheduleId);
          const id = current?.id ?? 'schedule-' + (commands.length + 1);
          const schedule: HubSchedule = {
            id, title: command.title, prompt: command.prompt, cron: command.cron, timeZone: command.timeZone, projectId: command.projectId,
            ...(command.model === undefined ? {} : { model: command.model }),
            newConversation: command.newConversation, archiveWhenIdle: command.newConversation ? command.archiveWhenIdle : false,
            enabled: current?.enabled ?? true, createdAt: current?.createdAt ?? now, updatedAt: now,
          };
          hub.schedules = [...(hub.schedules ?? []).filter(item => item.id !== id), schedule];
          hub.revision += 1;
          receipt = { kind: 'schedule', id };
        }
      }
      if (command.type === 'schedule.setEnabled') {
        const hub = value.state.hubs.find(item => item.id === command.hubId);
        const schedule = hub?.schedules?.find(item => item.id === command.scheduleId);
        if (hub && schedule) { schedule.enabled = command.enabled; schedule.updatedAt = now; hub.revision += 1; }
      }
      if (command.type === 'schedule.delete') {
        const hub = value.state.hubs.find(item => item.id === command.hubId);
        if (hub) {
          const found = hub.schedules?.find(item => item.id === command.scheduleId);
          if (found) { hub.schedules = (hub.schedules ?? []).filter(item => item.id !== command.scheduleId); hub.revision += 1; receipt = { kind: 'schedule', id: found.id }; }
        }
      }
      if (command.type === 'schedule.runNow') {
        const hub = value.state.hubs.find(item => item.id === command.hubId);
        const schedule = hub?.schedules?.find(item => item.id === command.scheduleId);
        if (hub && schedule) {
          const runtime = value.scheduleRuntime ?? {};
          value.scheduleRuntime = { ...runtime, [hub.id]: { ...(runtime[hub.id] ?? {}), [schedule.id]: { running: false, lastRun: { status: 'sent', at: now, manual: true, sessionId: 's-' + schedule.id } } } };
        }
      }
      if (command.type === 'note.delete') {
        const hub = value.state.hubs.find(item => item.notes.some(note => note.id === command.noteId));
        if (hub !== undefined) hub.notes = hub.notes.filter(note => !(note.id === command.noteId && note.taskId === command.taskId));
        receipt = { kind: 'note', id: command.noteId };
      }
      if (command.type === 'board.create') { const hub = value.state.hubs.find(item => item.id === command.hubId); if (hub) { const board = { id: 'board-' + (commands.length + 1), name: command.name, workflowYaml: workflowYaml(), workflow: structuredClone(firstBoard.workflow), createdAt: now, updatedAt: now }; hub.boards.push(board); receipt = { kind: 'board', id: board.id }; } }
      if (command.type === 'hub.create') { const created: HubState = { id: 'hub-' + (commands.length + 1), name: command.name, revision: 0, projects: [], boards: [], tasks: [], notes: [], createdAt: now, updatedAt: now }; value.state.hubs.push(created); receipt = { kind: 'hub', id: created.id }; }
      const relocatedProject = command.type === 'project.relocationRetry' || command.type === 'project.relocationCancel'
        ? value.state.hubs.flatMap(hub => hub.projects).find(project => project.id === command.projectId)
        : undefined;
      if (relocatedProject?.operation !== undefined) {
        if (command.type === 'project.relocationRetry') { relocatedProject.operation.phase = 'queued'; delete relocatedProject.operation.error; }
        if (command.type === 'project.relocationCancel') delete relocatedProject.operation;
      }
      const snapshot = publish();
      return receipt ? { ...snapshot, commandReceipt: receipt } : snapshot;
    },
    branches: async () => ['main', 'feature'],
    mcpServers: async () => [...(options.mcpServers ?? [])],
    // The file scenario serves each attachment's bytes, so download and a restored
    // answer file behave as they do against the real host.
    ...(options.taskFiles === true ? {
      readTaskAttachment: async (request: { taskId: string; attachmentId: string }) => ({ name: request.attachmentId + '.txt', bytes: 3, origin: 'path', data: 'YWJj' }),
      saveQuestionAttachment: async (request: { name: string; data: string }) => ({ id: 'draft-' + request.name, name: request.name, bytes: 3 }),
      readQuestionAttachment: async () => ({ name: 'draft.txt', data: 'YWJj' }),
    } : {}),
    modelCatalog: async () => {
      if (options.modelCatalogFailure) throw { code: 'MODEL_CATALOG_UNAVAILABLE', message: 'The model catalog is unavailable.' };
      return { default: { provider: 'deepseek', model: 'chat' }, providers: [{ id: 'deepseek', name: 'DeepSeek', models: [{ id: 'chat', name: 'Chat' }, { id: 'reason', name: 'Reason' }] }], failures: [] };
    },
    worktreeDefault: async taskId => { const task = value.state.hubs[0]!.tasks.find(item => item.id === taskId); const project = value.state.hubs[0]!.projects.find(item => item.id === task?.projectId); const branchName = taskTitleSlug(task?.title ?? 'task'); return { kind: 'derived' as const, branchName, path: defaultWorktreeDestination({ gitRootPath: project?.gitRootPath, basePath: value.state.settings?.worktreeBasePath, branchName }) }; },
    detectProject: async (pathValue: string) => options.detect === 'git'
      ? { kind: 'git' as const, projectPath: pathValue, gitRootPath: '/repo', defaultBranch: 'main' }
      : { kind: 'folder' as const, projectPath: pathValue },
    sharing: async (command: SharingCommand) => {
      sharingCommands.push(structuredClone(command));
      if (options.shareFailure) throw { code: 'SHARING_FAILED', message: 'The publishing operation could not be completed.' };
      if (options.folderRefusal && command.type === 'sharing.connect') throw { code: 'SHARING_FOLDER_MISSING', message: 'The selected folder does not exist.' };
      if (options.shareRefusal) throw { code: 'SHARING_REFUSED', message: 'The team configuration cannot be applied until these boards are resolved.', details: { blockers: [{ code: 'SHARING_ORPHAN_COLUMNS', message: 'Board "Harness board" would leave 2 tasks in column "plan", which the team workflow does not define.' }] } };
      const hubId = 'hubId' in command ? command.hubId : undefined;
      const current = hubId === undefined ? undefined : value.sharing[hubId];
      if (current && hubId !== undefined) value.sharing[hubId] = { ...current, drafts: Math.max(0, current.drafts - 1), ...(command.type === 'sharing.check' ? { lastCheckedAt: '2026-10-21T00:05:00Z' } : {}) };
      if (command.type === 'sharing.disconnect' && hubId !== undefined) delete value.sharing[hubId];
      if (command.type === 'sharing.connect' && command.provider === 'google-drive-local' && command.settings?.path !== undefined) {
        value.sharing.hub = localDriveSharing(command.settings.path, command.settings.path.endsWith('/Projetos') ? 'preview' : 'published');
      }
      if (command.type === 'sharing.changeLocation' && command.settings.path !== undefined) {
        value.sharing.hub = localDriveSharing(command.settings.path, command.settings.path.endsWith('/Projetos') || command.settings.path.endsWith('/Website') ? 'preview' : 'published');
      }
      return publish();
    },
    localDrive: async (request: LocalDriveRequest) => {
      if (options.drive === 'error') throw { code: 'SHARING_DRIVE_DISCOVERY_FAILED', message: 'Google Drive discovery could not be completed.' };
      return drivePage(request);
    },
    subscribe: listener => { const wrapped = (snapshot: TestSnapshot) => listener(snapshot); listeners.add(wrapped); return () => listeners.delete(wrapped); },
    ...(options.transfer?.exportResult === undefined ? {} : { exportWorkflows: async () => options.transfer!.exportResult! }),
    ...(options.transfer?.importPlan === undefined ? {} : { readWorkflowImport: async () => options.transfer!.importPlan! }),
  };
  const mutate = (change: (state: TestSnapshot['state']) => void): void => { change(value.state); publish(); };
  return { api, snapshot: () => withLegacy(clone(value)), commands: () => structuredClone(commands), sharingCommands: () => structuredClone(sharingCommands), mutate };
}

export function workflowYaml(restricted = false, applyInstruction = false, restrictedNext = false): string {
  return ['name: Harness flow', 'initial_column: explore', 'columns:', '  - id: explore', '    label: Explore', ...(restrictedNext ? ['    allowed_transitions: [apply]'] : restricted ? ['    allowed_transitions: [propose]'] : []), '  - id: propose', '    label: Propose', ...(restricted ? [] : ['    on_enter_prompt: |', '      Plan this task.']), '  - id: apply', '    label: Apply', ...(applyInstruction ? ['    on_enter_prompt: |', '      Apply the plan.'] : []), 'groups:', '  - id: planning', '    label: Planning', '    columns: [explore, propose]', ''].join(String.fromCharCode(10));
}

function firstExecutionTask(): HubTask {
  return { ...task('first', 'First execution task', 'explore', -1), sessionIds: [], closedSessionIds: [] };
}
function blockedBindingTask(): HubTask {
  return {
    ...task('broken', 'Broken binding task', 'explore', -2), sessionIds: [], closedSessionIds: [],
    worktree: { path: '/worktrees/broken', branch: 'broken', owned: true, status: 'error', error: { code: 'WORKTREE_CREATE_FAILED', message: 'The checkout could not be created.' } },
  };
}

function clone(value: KanbanSnapshot): KanbanSnapshot {
  const normalized = withLegacy(value);
  return structuredClone({
    sequence: normalized.sequence, stateRevision: normalized.stateRevision,
    attention: normalized.attention, conversationAttention: normalized.conversationAttention,
    sharing: normalized.sharing ?? {},
    ...(normalized.conversationObservations === undefined ? {} : { conversationObservations: normalized.conversationObservations }),
    ...(normalized.scripted === undefined ? {} : { scripted: normalized.scripted }),
    ...(normalized.sharingAuth === undefined ? {} : { sharingAuth: normalized.sharingAuth }),
    ...(normalized.retainedCheckouts === undefined ? {} : { retainedCheckouts: normalized.retainedCheckouts }),
    ...(normalized.scheduleRuntime === undefined ? {} : { scheduleRuntime: normalized.scheduleRuntime }),
    state: { hubs: normalized.state.hubs, settings: normalized.state.settings ?? { revision: 0 } },
  });
}
function withLegacy(snapshot: KanbanSnapshot): TestSnapshot {
  const state = { hubs: snapshot.state.hubs } as KanbanState & Omit<BoardState, 'settings'> & { settings: any };
  let settingsValue = structuredClone(snapshot.state.settings);
  const rawState = snapshot.state as unknown as Record<string, unknown>;
  const firstHub = state.hubs[0]; const firstBoard = firstHub?.boards[0];
  if (firstHub && firstBoard) {
    if (Object.prototype.hasOwnProperty.call(rawState, 'tasks') && Array.isArray(rawState.tasks)) firstHub.tasks = rawState.tasks as HubState['tasks'];
    if (Object.prototype.hasOwnProperty.call(rawState, 'projects') && Array.isArray(rawState.projects)) firstHub.projects = rawState.projects as HubState['projects'];
    if (Object.prototype.hasOwnProperty.call(rawState, 'notes') && Array.isArray(rawState.notes)) firstHub.notes = rawState.notes as HubState['notes'];
    if (Object.prototype.hasOwnProperty.call(rawState, 'revision') && typeof rawState.revision === 'number') firstHub.revision = rawState.revision;
    if (Object.prototype.hasOwnProperty.call(rawState, 'workflowYaml') && typeof rawState.workflowYaml === 'string') firstBoard.workflowYaml = rawState.workflowYaml;
    if (Object.prototype.hasOwnProperty.call(rawState, 'workflow') && rawState.workflow) firstBoard.workflow = rawState.workflow as BoardState['workflow'];
  }
  const hub = () => state.hubs[0]!; const board = () => hub().boards[0]!;
  Object.defineProperties(state, {
    schemaVersion: { get: () => 2, configurable: true },
    revision: { get: () => hub().revision, set: (value: number) => { hub().revision = value; }, configurable: true },
    workflowYaml: { get: () => board().workflowYaml, set: (value: string) => { board().workflowYaml = value; }, configurable: true },
    workflow: { get: () => board().workflow, set: (value: BoardState['workflow']) => { board().workflow = value; }, configurable: true },
    projects: { get: () => hub().projects, set: (value: BoardState['projects']) => { hub().projects = value; }, configurable: true },
    tasks: { get: () => hub().tasks, set: (value: BoardState['tasks']) => { hub().tasks = value as HubState['tasks']; }, configurable: true },
    notes: { get: () => hub().notes, set: (value: BoardState['notes']) => { hub().notes = value; }, configurable: true },
    settings: { get: () => settingsValue, set: (value: Partial<KanbanState['settings']> & { worktreeBasePath?: string } | undefined) => { if (!value) { settingsValue = { revision: settingsValue.revision }; return; } settingsValue = ('revision' in value ? { revision: value.revision ?? 0, ...(value.worktreeBasePath ? { worktreeBasePath: value.worktreeBasePath } : {}) } : { ...settingsValue, ...value }) as KanbanState['settings']; }, configurable: true },
  });
  return { ...snapshot, state };
}

function longTitleTask(): HubTask {
  return { ...task('long-title', 'A very long task title that should wrap across multiple lines in the narrow card', 'apply', 45), projectId: 'p2' };
}
function deleteTarget(): HubTask {
  return { ...task('delete-target', 'Delete target', 'propose', 42), sessionIds: ['s-delete-target-1', 's-delete-target-2'], effectiveCwd: '/worktrees/delete-target', worktree: { path: '/worktrees/delete-target', branch: 'delete-target', owned: true, status: 'ready' }, unclaimedWorktrees: [{ path: '/manual/delete-checkout', branch: 'manual', error: { code: 'DETACHED', message: 'Detached checkout.' } }] };
}
/** A checkout attached from elsewhere: a deletion keeps it on disk and asks for no discard. */
function attachedDeleteTarget(): HubTask {
  return { ...task('attached-target', 'Attached target', 'apply', 48), sessionIds: ['s-attached-target'], effectiveCwd: '/worktrees', worktree: { path: '/worktrees/team/external/a-very-long-attached-checkout-name-for-the-narrow-dialog', branch: 'external/task-48', owned: false, status: 'ready' } };
}
/** A worktree-only removal that failed on sharing; only that kind offers force. */
function failedSharedRemoval(): HubTask {
  return {
    ...task('failed-removal', 'Failed removal', 'apply', 49), effectiveCwd: '/worktrees/failed-removal',
    worktree: { path: '/worktrees/failed-removal', branch: 'failed-removal', owned: true, status: 'ready' },
    operation: {
      id: 'failed-removal-op', request: { kind: 'remove', discardChanges: false, expectedWorktreePath: '/worktrees/failed-removal' },
      phase: 'failed', targetPath: '/worktrees/failed-removal', previousDirectories: {}, switchedSessionIds: [], archivedSessionIds: [], gitCompleted: false, createdAt: 'now',
      error: { code: 'SHARED_WORKTREE', message: 'Another DSH conversation is using this checkout.', details: { path: '/worktrees/failed-removal', failedPhase: 'preflight', blockers: [{ kind: 'task', taskId: 'other', title: 'Other task', path: '/worktrees/failed-removal' }] } },
    },
  };
}
function failedDeleteReturn(): HubTask {
  const value = failedDelete();
  return { ...value, id: 'failed-delete-return', title: 'Failed return', position: 44, sessionIds: ['s-failed-delete-return'], operation: { ...value.operation!, id: 'failed-delete-return-op', archivedSessionIds: [], error: { code: 'SHARED_WORKTREE', message: 'Another DSH conversation is using this checkout.', details: { sessionId: 'child', path: '/worktrees/failed-delete', failedPhase: 'preflight' } } } };
}
function failedCreate(): HubTask {
  return {
    ...task('failed-create', 'Failed create', 'apply', 46), effectiveCwd: '/repo',
    operation: {
      id: 'failed-create-op', request: { kind: 'create', mode: 'new', path: '/worktrees/team/failed-create', branchName: 'failed-create' },
      phase: 'failed', targetPath: '/worktrees/team/failed-create', previousDirectories: {}, switchedSessionIds: [], archivedSessionIds: [], gitCompleted: false, createdAt: 'now',
      error: { code: 'GIT_TIMEOUT', message: 'The Git operation exceeded its execution deadline.', details: { failedPhase: 'git', gitAttempted: true } },
      createAttempt: {
        operationId: 'failed-create-op', path: '/worktrees/team/failed-create', gitRootPath: '/repo', branchName: 'failed-create', mode: 'new', absentBefore: true, sourceCommit: 'abc1234',
        observed: { directory: 'present', registration: 'none', at: 'now', parentCandidates: ['/worktrees/team'] },
      },
    },
  };
}
function slowCreate(): HubTask {
  return {
    ...task('slow-create', 'Creating checkout', 'apply', 47), effectiveCwd: '/repo',
    operation: {
      id: 'slow-create-op', request: { kind: 'create', mode: 'new', path: '/worktrees/slow-create', branchName: 'slow-create' },
      phase: 'git', targetPath: '/worktrees/slow-create', previousDirectories: {}, switchedSessionIds: [], archivedSessionIds: [], gitCompleted: false, createdAt: 'now',
      createAttempt: { operationId: 'slow-create-op', path: '/worktrees/slow-create', gitRootPath: '/repo', branchName: 'slow-create', mode: 'new', absentBefore: true, sourceCommit: 'abc1234', reusedBranch: true },
    },
  };
}
function failedDelete(): HubTask {
  return { ...task('failed-delete', 'Failed delete', 'apply', 43), effectiveCwd: '/worktrees/failed-delete', worktree: { path: '/worktrees/failed-delete', branch: 'failed-delete', owned: true, status: 'ready' }, operation: { id: 'failed-delete-op', request: { kind: 'delete', discardChanges: false, expectedWorktreePath: '/worktrees/failed-delete' }, phase: 'failed', targetPath: '/worktrees/failed-delete', previousDirectories: {}, switchedSessionIds: [], archivedSessionIds: ['s-failed-delete'], gitCompleted: true, createdAt: 'now', error: { code: 'ARCHIVE_FAILED', message: 'The native archiving step could not finish.', details: { path: '/worktrees/failed-delete', failedPhase: 'archiving' } } } };
}
