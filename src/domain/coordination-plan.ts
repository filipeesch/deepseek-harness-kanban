import { KanbanError, invariant } from '../shared/errors.js';
import type { Board, Column, HubState, HubTask } from '../shared/types.js';
import type {
  CoordinationActivation,
  CoordinationEntryFact,
  CoordinationGate,
  CoordinationGateInput,
  CoordinationHalt,
  CoordinationHold,
  CoordinationPlan,
  CoordinationPlanPatch,
  CoordinationPrerequisite,
  CoordinationRelease,
  CoordinationSlots,
  CoordinationStageRef,
  CoordinationWake,
} from '../shared/coordination.js';
import { COORDINATION_LIMITS } from '../shared/coordination.js';
import type {
  CoordinationDecision,
  CoordinationFinding,
  CoordinationGateView,
  CoordinationMilestoneView,
  CoordinationPlanView,
  CoordinationValidation,
  CoordinationWakeAnalysis,
  CoordinationWakeMember,
} from './coordination-types.js';
import type { OperationDeps } from './hub-operations.js';
import { ensureLocalStageIdentity } from './stage-identity.js';
import { ownedStageTargets } from './coordination-route.js';
import { hasOnwardRoute, ownsStageRouting, transitionAccess } from './transitions.js';
import { stageKind } from './stage-kind.js';
import { parallelismSuggestions } from './coordination-suggestions.js';

export type { CoordinationDecision, CoordinationFinding, CoordinationGateView, CoordinationMilestoneView, CoordinationPlanView, CoordinationValidation, CoordinationWakeAnalysis, CoordinationWakeMember } from './coordination-types.js';
export type { CoordinationGate, CoordinationGateInput, CoordinationPlan, CoordinationPlanPatch } from '../shared/coordination.js';

/** The board-scoped identity a stage currently resolves to; absent on a stage the board never identified. */
export function currentStageIdentity(board: Pick<Board, 'workflow' | 'localStageIdentities'>, columnId: string): string | undefined {
  const column = board.workflow.columns.find(value => value.id === columnId);
  if (column === undefined) return undefined;
  return board.localStageIdentities?.[columnId] ?? column.key;
}

/** The current stage a captured identity names, or undefined when the board no longer carries it. */
export function resolveCoordinationStage(board: Pick<Board, 'workflow' | 'localStageIdentities'>, stage: CoordinationStageRef): Column | undefined {
  return board.workflow.columns.find(column => currentStageIdentity(board, column.id) === stage.stageIdentity);
}

/**
 * Whether one card has provably reached one stable stage: a recorded entry fact,
 * or the card's own current placement. A skipped stage, a same-stage reorder, or
 * an ambiguous historical column label never proves one.
 */
export function reachedCoordinationStage(hub: Pick<HubState, 'coordination' | 'tasks' | 'boards'>, taskId: string, stageIdentity: string): boolean {
  const task = hub.tasks.find(value => value.id === taskId);
  // Arriving in the column while the entry is still held proves nothing: the work the
  // milestone stands for has not been released to the card yet.
  // A resumed card waiting for a slot already had its entry released, so it keeps its proof.
  const withheld = task?.heldEntry !== undefined && task.heldEntry.mode !== 'resume' ? task.heldEntry.entryId : undefined;
  if ((hub.coordination?.entries ?? []).some(fact => fact.taskId === taskId && fact.stageIdentity === stageIdentity && fact.entryId !== withheld)) return true;
  if (task === undefined || withheld !== undefined) return false;
  const board = hub.boards.find(value => value.id === task.boardId);
  return board === undefined ? false : currentStageIdentity(board, task.columnId) === stageIdentity;
}

/** Record the stage entry one placement established; repeating the same entry identity writes nothing. */
export function recordCoordinationEntry(hub: HubState, board: Pick<Board, 'workflow' | 'localStageIdentities'>, task: HubTask, at: string): CoordinationEntryFact | undefined {
  const entry = task.stageEntry;
  if (entry === undefined) return undefined;
  const state = (hub.coordination ??= { plans: [], entries: [], releases: [] });
  if (state.entries.some(fact => fact.entryId === entry.id)) return undefined;
  if (state.entries.length >= COORDINATION_LIMITS.entryFactsPerHub) return undefined;
  const identity = entry.stageIdentity ?? currentStageIdentity(board, entry.columnId);
  if (identity === undefined) return undefined;
  const fact: CoordinationEntryFact = { entryId: entry.id, taskId: task.id, columnId: entry.columnId, stageIdentity: identity, enteredAt: entry.enteredAt, at };
  state.entries.push(fact);
  return fact;
}

/**
 * A placement the plan holds proves nothing: the entry fact the placement wrote is
 * withdrawn until the entry is released, so no dependent gate opens on a card that has
 * not yet received the work its milestone stands for.
 */
export function withholdEntryFact(hub: HubState, entryId: string): void {
  const state = hub.coordination;
  if (state === undefined) return;
  state.entries = state.entries.filter(fact => fact.entryId !== entryId);
}

/** Seed the provable current placement of every task that already recorded a stage entry. */
export function seedCoordinationEntries(hub: HubState): void {
  for (const board of hub.boards) {
    for (const task of hub.tasks.filter(value => value.boardId === board.id)) {
      if (task.stageEntry === undefined) continue;
      // An entry the plan still holds has proven nothing yet: its fact is recorded at release,
      // so a reload must not stamp it with the load time. A resumed card's entry was released.
      if (task.heldEntry !== undefined && task.heldEntry.mode !== 'resume' && task.heldEntry.entryId === task.stageEntry.id) continue;
      recordCoordinationEntry(hub, board, task, task.updatedAt);
    }
  }
}

function requiredText(value: unknown, label: string, limit: number): string {
  invariant(typeof value === 'string' && value.trim().length > 0, 'INVALID_INPUT', label + ' must be nonempty text.');
  const text = value.trim();
  invariant(text.length <= limit, 'INVALID_INPUT', label + ' must be at most ' + limit + ' characters.');
  return text;
}

function requireCard(hub: HubState, taskId: string): HubTask {
  const task = hub.tasks.find(value => value.id === taskId);
  invariant(task, 'TASK_NOT_FOUND', 'Task does not exist.');
  return task;
}

/** The board a referenced card actually lives on: every step resolves on its own card's board. */
function boardOfTask(hub: HubState, taskId: string): Board | undefined {
  const task = hub.tasks.find(value => value.id === taskId);
  return task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
}

function boardOfPlan(hub: HubState, plan: Pick<CoordinationPlan, 'boardId'>): Board {
  const board = hub.boards.find(value => value.id === plan.boardId);
  invariant(board, 'BOARD_NOT_FOUND', 'The plan board no longer exists.');
  return board;
}

function stageRef(board: Board, columnId: string, deps: OperationDeps): CoordinationStageRef {
  const column = board.workflow.columns.find(value => value.id === columnId);
  invariant(column !== undefined, 'INVALID_STAGE', 'The stage ' + columnId + ' does not exist on this board.');
  return { columnId, stageIdentity: ensureLocalStageIdentity(board, columnId, deps.id) };
}

function fulfilledPrerequisiteIds(gate: CoordinationGate): Set<string> {
  return new Set(gate.prerequisites.map(value => value.id));
}

function normalizePrerequisites(hub: HubState, gate: CoordinationGateInput, deps: OperationDeps): CoordinationPrerequisite[] {
  const inputs = gate.prerequisites ?? [];
  invariant(inputs.length <= COORDINATION_LIMITS.prerequisitesPerGate,
    'INVALID_INPUT', 'A gate can require at most ' + COORDINATION_LIMITS.prerequisitesPerGate + ' milestones.');
  const seen = new Set<string>();
  return inputs.map(input => {
    const taskId = requiredText(input?.taskId, 'Prerequisite task', 200);
    const columnId = requiredText(input.columnId, 'Prerequisite stage', 200);
    const key = taskId + '\u0000' + columnId;
    invariant(!seen.has(key), 'INVALID_INPUT', 'A gate cannot require the same milestone twice.');
    seen.add(key);
    const board = boardOfTask(hub, taskId);
    invariant(board !== undefined, 'TASK_NOT_FOUND', 'Prerequisite card ' + taskId + ' does not exist in this Hub.');
    return { id: deps.id(), taskId, stage: stageRef(board, columnId, deps) };
  });
}

function sameMilestones(current: readonly CoordinationPrerequisite[], next: readonly CoordinationPrerequisite[]): boolean {
  const describe = (values: readonly CoordinationPrerequisite[]): string[] => values
    .map(value => value.taskId + '\u0000' + value.stage.stageIdentity)
    .sort();
  const left = describe(current);
  const right = describe(next);
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** Normalize the parallelism limit supplied at Start; an integer from 1 to 20. */
export function normalizeMaxParallel(value: unknown): number {
  invariant(typeof value === 'number' && Number.isSafeInteger(value)
    && value >= COORDINATION_LIMITS.minParallel && value <= COORDINATION_LIMITS.maxParallel,
    'INVALID_INPUT', 'Start max parallel must be an integer from ' + COORDINATION_LIMITS.minParallel + ' to ' + COORDINATION_LIMITS.maxParallel + '.');
  return value;
}

/** One gate as a caller authors it; an edited gate keeps its identity and refreshes its update time. */
function normalizeGate(hub: HubState, input: CoordinationGateInput, deps: OperationDeps, existing?: CoordinationGate): CoordinationGate {
  const taskId = requiredText(input?.taskId, 'Gate card', 200);
  const cardBoard = boardOfTask(hub, taskId);
  invariant(cardBoard !== undefined, 'TASK_NOT_FOUND', 'Gate card ' + taskId + ' does not exist in this Hub.');
  const stage = stageRef(cardBoard, requiredText(input.columnId, 'Gate destination stage', 200), deps);
  const unlockContext = requiredText(input.unlockContext, 'Gate paragraph', COORDINATION_LIMITS.paragraphLength);
  const prerequisites = normalizePrerequisites(hub, input, deps);
  return {
    id: existing?.id ?? deps.id(),
    taskId,
    stage,
    prerequisites,
    unlockContext,
    updatedAt: deps.now(),
  };
}

function uniqueGateTargets(gates: readonly CoordinationGate[]): boolean {
  const seen = new Set<string>();
  for (const gate of gates) {
    const key = gate.taskId + '\u0000' + gate.stage.stageIdentity;
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

export interface CoordinationPlanInput {
  readonly id?: string;
  readonly ownerTaskId: string;
}

export function requireCoordinationPlan(hub: Pick<HubState, 'coordination'>, planId: string): CoordinationPlan {
  const plan = (hub.coordination?.plans ?? []).find(value => value.id === planId);
  invariant(plan, 'PLAN_NOT_FOUND', 'Coordination plan does not exist.');
  return plan;
}

/** Create one inert draft owned by a planning card. Creating never moves a card or starts work. */
export function createCoordinationPlan(hub: HubState, input: CoordinationPlanInput, deps: OperationDeps): CoordinationPlan {
  const ownerTaskId = requiredText(input?.ownerTaskId, 'Plan owner task', 200);
  const owner = requireCard(hub, ownerTaskId);
  const board = hub.boards.find(value => value.id === owner.boardId);
  invariant(board, 'BOARD_NOT_FOUND', 'The planning card board does not exist.');
  const state = (hub.coordination ??= { plans: [], entries: [], releases: [] });
  invariant(state.plans.length < COORDINATION_LIMITS.plansPerHub, 'PLAN_LIMIT', 'A Hub can hold at most ' + COORDINATION_LIMITS.plansPerHub + ' coordination plans.');
  invariant(!state.plans.some(plan => plan.ownerTaskId === ownerTaskId), 'PLAN_EXISTS', 'This planning card already owns a coordination plan.');
  const at = deps.now();
  const plan: CoordinationPlan = {
    id: input.id ?? deps.id(), ownerTaskId, boardId: board.id, projectId: owner.projectId,
    state: 'draft', revision: 1, members: [], gates: [], createdAt: at, updatedAt: at,
  };
  state.plans.push(plan);
  hub.updatedAt = at;
  return plan;
}

/** The receipt of one accepted patch: the identifiers it affected, never the plan body. */
export interface CoordinationPatchReceipt {
  readonly addedMembers: readonly string[];
  readonly removedMembers: readonly string[];
  readonly addedGates: readonly string[];
  readonly editedGates: readonly string[];
  readonly removedGates: readonly string[];
  readonly reopenedMembers: readonly string[];
}

/** One accepted patch: the new revision and its small receipt. */
export interface CoordinationPatchResult {
  readonly plan: CoordinationPlan;
  readonly changed: CoordinationPatchReceipt;
}

/** Whether a gate already committed a release. */
function gateHasRelease(hub: Pick<HubState, 'coordination'>, gate: CoordinationGate): boolean {
  return (hub.coordination?.releases ?? []).some(release => release.gateId === gate.id);
}

/** Whether one card has a pending transition toward the gate's destination stage. */
function cardPendingTowardGate(hub: Pick<HubState, 'tasks' | 'boards'>, gate: CoordinationGate): boolean {
  const task = hub.tasks.find(value => value.id === gate.taskId);
  const pending = task?.pendingTransition;
  if (pending === undefined) return false;
  if (pending.destinationStageIdentity !== undefined && pending.destinationStageIdentity === gate.stage.stageIdentity) return true;
  const board = boardOfTask(hub as HubState, gate.taskId);
  if (board === undefined) return pending.columnId === gate.stage.columnId;
  return currentStageIdentity(board, pending.columnId) === gate.stage.stageIdentity;
}

/** Whether one member was woken in the current activation of an active plan. */
function memberWokenInActivation(plan: CoordinationPlan, taskId: string): boolean {
  if (plan.state !== 'active' || plan.lastActive?.activation === undefined) return false;
  return (plan.lastActive.wakes ?? []).some(wake => wake.taskId === taskId);
}

/** Whether one member counts as in progress for plan edits: not finished and in an active stage or pending toward one. */
export function planMemberInProgress(plan: CoordinationPlan, task: HubTask, board: Board): boolean {
  if (plan.finished?.[task.id] !== undefined) return false;
  return memberInProgress(board, task);
}

/**
 * Apply one partial patch atomically. A draft or stopped plan accepts every edit as
 * one new authored revision; an active plan accepts only edits to its not-yet-started
 * gates and members, and refreshes its active rules in the same transaction.
 */
export function patchCoordinationPlan(hub: HubState, planId: string, patch: CoordinationPlanPatch, deps: OperationDeps): CoordinationPatchResult {
  const plan = requireCoordinationPlan(hub, planId);
  invariant(Number.isSafeInteger(patch.expectedRevision) && patch.expectedRevision === plan.revision,
    'REVISION_CONFLICT', 'The plan changed since the reviewed revision; read it again before patching.');
  const board = boardOfPlan(hub, plan);
  requireCard(hub, plan.ownerTaskId);
  const adds = (patch.addMembers ?? []).map(value => requiredText(value, 'Plan member task', 200));
  const removes = (patch.removeMembers ?? []).map(value => requiredText(value, 'Plan member task', 200));
  const reopen = (patch.reopenMembers ?? []).map(value => requiredText(value, 'Reopen member task', 200));
  const removeGates = [...new Set(patch.removeGates ?? [])];
  const upserts = patch.upsertGates ?? [];
  invariant(adds.length + removes.length + reopen.length + removeGates.length + upserts.length > 0, 'INVALID_INPUT', 'A patch must change at least one member, gate, or reopened member.');
  for (const id of removeGates) invariant(plan.gates.some(gate => gate.id === id), 'GATE_NOT_FOUND', 'The gate to remove does not exist.');
  for (const id of reopen) invariant(plan.members.includes(id), 'INVALID_INPUT', 'Member ' + id + ' is not a member of this plan.');
  const active = plan.state === 'active';
  const activeGateEditable = (gate: CoordinationGate): void => {
    if (!active) return;
    if (gateHasRelease(hub, gate) || cardPendingTowardGate(hub, gate)) {
      throw new KanbanError('GATE_STARTED', 'Gate ' + gate.id + ' already started and cannot be changed on an active plan.');
    }
  };
  const activeMemberRemovable = (memberId: string): void => {
    if (!active) return;
    const task = hub.tasks.find(value => value.id === memberId);
    const memberBoard = task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
    if (memberWokenInActivation(plan, memberId) || (task !== undefined && memberBoard !== undefined && planMemberInProgress(plan, task, memberBoard))) {
      throw new KanbanError('MEMBER_STARTED', 'Member ' + memberId + ' started or was woken in this activation and cannot be removed from an active plan.');
    }
  };
  for (const id of removeGates) activeGateEditable(plan.gates.find(gate => gate.id === id)!);
  for (const input of upserts) {
    if (input.id === undefined) continue;
    const existing = plan.gates.find(gate => gate.id === input.id);
    invariant(existing, 'GATE_NOT_FOUND', 'The gate to edit does not exist.');
    activeGateEditable(existing!);
  }
  for (const memberId of removes) {
    invariant(plan.members.includes(memberId), 'INVALID_INPUT', 'Member ' + memberId + ' is not a member of this plan.');
    activeMemberRemovable(memberId);
    if (active) for (const gate of plan.gates) if (gate.taskId === memberId) activeGateEditable(gate);
  }
  const gates = plan.gates.filter(gate => !removeGates.includes(gate.id)).map(gate => ({ ...gate }));
  const addedGates: string[] = [];
  const editedGates: string[] = [];
  for (const input of upserts) {
    if (input.id === undefined) {
      const created = normalizeGate(hub, input, deps);
      gates.push(created);
      addedGates.push(created.id);
      continue;
    }
    const existing = gates.find(gate => gate.id === input.id);
    invariant(existing, 'GATE_NOT_FOUND', 'The gate to edit does not exist.');
    gates[gates.indexOf(existing!)] = normalizeGate(hub, input, deps, existing);
    editedGates.push(existing!.id);
  }
  invariant(gates.length <= COORDINATION_LIMITS.gatesPerPlan, 'PLAN_LIMIT', 'A plan can hold at most ' + COORDINATION_LIMITS.gatesPerPlan + ' gates.');
  invariant(uniqueGateTargets(gates), 'PLAN_CONFLICT', 'Two gates in this plan target the same card and destination stage.');
  const removed = new Set(removes);
  // Removing a member retires the gates that guarded its entries: a gate on a
  // non-member could never be inspected through the overview that owns it.
  const survivingGates = gates.filter(gate => !removed.has(gate.taskId));
  const retained = plan.members.filter(member => !removed.has(member));
  const members = [...new Set([...retained, ...adds, ...survivingGates.map(gate => gate.taskId)])];
  invariant(members.length <= COORDINATION_LIMITS.membersPerPlan, 'PLAN_LIMIT', 'A plan can hold at most ' + COORDINATION_LIMITS.membersPerPlan + ' members.');
  for (const member of members) invariant(hub.tasks.some(task => task.id === member), 'INVALID_TARGET', 'A plan member must be a card of this Hub.');
  const finished: Record<string, string> = { ...(plan.finished ?? {}) };
  const woken: Record<string, string> = { ...(plan.woken ?? {}) };
  const reopenedMembers: string[] = [];
  for (const memberId of reopen) {
    if (finished[memberId] !== undefined) {
      delete finished[memberId];
      reopenedMembers.push(memberId);
      // A reopened member is eligible for a wake like one that was never woken.
      delete woken[memberId];
    }
  }
  const revision = plan.revision + 1;
  const at = deps.now();
  const next: CoordinationPlan = {
    ...plan,
    members,
    gates: survivingGates,
    revision,
    updatedAt: at,
    ...(Object.keys(finished).length === 0 ? {} : { finished }),
    ...(Object.keys(woken).length === 0 ? {} : { woken }),
  };
  if (Object.keys(finished).length === 0) delete next.finished;
  if (Object.keys(woken).length === 0) delete next.woken;
  if (active && plan.lastActive !== undefined) {
    next.lastActive = {
      ...plan.lastActive,
      revision,
      members: [...members],
      gates: survivingGates.map(gate => ({ ...gate, stage: { ...gate.stage }, prerequisites: gate.prerequisites.map(value => ({ ...value, stage: { ...value.stage } })) })),
    };
  }
  const findings = structuralFindings(hub, next);
  invariant(findings.length === 0, 'INVALID_PLAN', findings[0]?.message ?? 'The coordination plan is invalid.');
  hub.coordination!.plans[hub.coordination!.plans.indexOf(plan)] = next;
  hub.updatedAt = next.updatedAt;
  return {
    plan: next,
    changed: {
      addedMembers: adds.filter(member => !plan.members.includes(member)),
      removedMembers: removes.filter(member => plan.members.includes(member)),
      addedGates,
      editedGates,
      removedGates: removeGates.filter(id => plan.gates.some(gate => gate.id === id)),
      reopenedMembers,
    },
  };
}

export interface CoordinationStartInput {
  readonly expectedRevision: number;
  readonly message: string;
  readonly maxParallel?: number;
  readonly nativeBusy?: (taskId: string) => boolean;
}

/**
 * Activate the reviewed revision and wake every free member. The host never moves a
 * card: the woken card declares its own transition under the active gates and slots.
 */
export function startCoordinationPlan(hub: HubState, planId: string, input: CoordinationStartInput, deps: OperationDeps): CoordinationPlan {
  const plan = requireCoordinationPlan(hub, planId);
  invariant(plan.state !== 'active', 'PLAN_ACTIVE', 'The plan is already active; stop it before starting it again.');
  invariant(Number.isSafeInteger(input.expectedRevision), 'REVISION_CONFLICT', 'Start requires the reviewed plan revision.');
  invariant(input.expectedRevision === plan.revision, 'REVISION_CONFLICT', 'The plan changed since the reviewed revision; read it again before starting it.');
  requireCard(hub, plan.ownerTaskId);
  const message = requiredText(input.message, 'Start message', COORDINATION_LIMITS.startMessageLength);
  const maxParallel = input.maxParallel === undefined ? COORDINATION_LIMITS.defaultMaxParallel : normalizeMaxParallel(input.maxParallel);
  const at = deps.now();
  const validation = validateCoordinationPlan(hub, plan, { maxParallel, nativeBusy: input.nativeBusy, activationAt: at });
  invariant(validation.ok, 'PLAN_INVALID', 'The plan cannot start: ' + (validation.ok ? '' : validation.findings.map(finding => finding.message).join(' ')));
  const activation: CoordinationActivation = { id: deps.id(), at, message, maxParallel };
  // A restart after Stop wakes nobody new when every member was already woken: that is how a
  // planner changes the limit. Validation refuses only when nobody could ever be woken, and it is
  // the single source of that refusal, so the wake report below only chooses whom to wake.
  const analysis = wakeAnalysis(hub, plan, { maxParallel, activationId: activation.id, fresh: true, nativeBusy: input.nativeBusy, activationAt: at });
  const wakes: CoordinationWake[] = analysis.wakeable.map(member => ({
    taskId: member.taskId,
    at,
    gateIdsDelivered: [...member.gateIds],
    stageAtWake: member.stageAtWake ?? '',
    confirmed: false,
  }));
  plan.state = 'active';
  plan.lastActive = freezePlan(plan, at, activation, wakes);
  for (const wake of wakes) { recordMemberWoken(plan, wake.taskId, at); for (const gateId of wake.gateIdsDelivered) recordGateDelivery(plan, wake.taskId, gateId, 'wake'); }
  plan.updatedAt = at;
  hub.updatedAt = at;
  return plan;
}

/** The immutable copy of one revision a Stop keeps enforcing. */
export function freezePlan(plan: CoordinationPlan, activatedAt: string, activation?: CoordinationActivation, wakes?: readonly CoordinationWake[]): NonNullable<CoordinationPlan['lastActive']> {
  return {
    revision: plan.revision,
    activatedAt,
    ...(activation === undefined ? {} : { activation }),
    ...(wakes === undefined ? {} : { wakes: wakes.map(wake => ({ ...wake, gateIdsDelivered: [...wake.gateIdsDelivered] })) }),
    members: [...plan.members],
    gates: plan.gates.map(gate => ({ ...gate, stage: { ...gate.stage }, prerequisites: gate.prerequisites.map(value => ({ ...value, stage: { ...value.stage } })) })),
  };
}

/** The effective parallelism limit: the frozen activation value, an override, or the default. */
export function effectiveMaxParallel(plan: CoordinationPlan, override?: number): number {
  if (override !== undefined) return override;
  if (plan.state === 'active' && plan.lastActive?.activation !== undefined) return plan.lastActive.activation.maxParallel;
  return COORDINATION_LIMITS.defaultMaxParallel;
}

export interface CoordinationStopInput {
  readonly haltInFlight?: boolean;
  readonly message?: string;
  /** Pending user work, read the way Start reads it: an unknown fact never frees a slot. */
  readonly nativeBusy?: (taskId: string) => boolean;
}

export interface CoordinationStopResult {
  readonly plan: CoordinationPlan;
  readonly affected: readonly string[];
}

/** Stop releasing entries while the last active rules keep governing existing holds. */
export function stopCoordinationPlan(hub: HubState, planId: string, input: CoordinationStopInput, deps: OperationDeps): CoordinationStopResult {
  const plan = requireCoordinationPlan(hub, planId);
  invariant(plan.state === 'active', 'PLAN_NOT_ACTIVE', 'Only an active plan can stop.');
  const at = deps.now();
  let affected: string[] = [];
  if (input.haltInFlight === true) {
    const message = requiredText(input.message, 'Halt message', COORDINATION_LIMITS.messageLength);
    affected = plan.members.filter(memberId => {
      if (plan.finished?.[memberId] !== undefined) return false;
      const task = hub.tasks.find(value => value.id === memberId);
      const board = task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
      if (task === undefined || board === undefined) return false;
      // Only a member that occupies a slot is halted: a held entry or a blocked stage holds none.
      return memberOccupiesSlot(hub, plan, task, board, input.nativeBusy);
    });
    const stopId = deps.id();
    const halts: CoordinationHalt[] = affected.map(taskId => ({ stopId, at, taskId, message, confirmed: false }));
    plan.halts = [...(plan.halts ?? []), ...halts];
  }
  plan.state = 'stopped';
  plan.updatedAt = at;
  hub.updatedAt = at;
  return { plan, affected };
}

/** The gates and revision a stopped or active plan still enforces. */
export function effectiveCoordinationRules(plan: CoordinationPlan): { revision: number; gates: readonly CoordinationGate[]; maxParallel: number } | undefined {
  if (plan.state === 'active') return { revision: plan.revision, gates: plan.gates, maxParallel: effectiveMaxParallel(plan) };
  if (plan.state === 'stopped' && plan.lastActive !== undefined) return { revision: plan.lastActive.revision, gates: plan.lastActive.gates, maxParallel: plan.lastActive.activation?.maxParallel ?? COORDINATION_LIMITS.defaultMaxParallel };
  return undefined;
}

/**
 * The one gate governing one card's entry into one stage. Competing plans are
 * refused at write time; a read that still sees them takes the lowest plan id so
 * two evaluations of the same state agree.
 */
export function governingCoordinationGate(hub: HubState, board: Board, taskId: string, columnId: string): { plan: CoordinationPlan; gate: CoordinationGate; revision: number } | undefined {
  const identity = currentStageIdentity(board, columnId);
  if (identity === undefined) return undefined;
  const matches: Array<{ plan: CoordinationPlan; gate: CoordinationGate; revision: number }> = [];
  for (const plan of [...(hub.coordination?.plans ?? [])].sort((left, right) => left.id.localeCompare(right.id))) {
    const rules = effectiveCoordinationRules(plan);
    if (rules === undefined) continue;
    for (const gate of rules.gates) {
      if (gate.taskId !== taskId) continue;
      if (gate.stage.stageIdentity !== identity) continue;
      matches.push({ plan, gate, revision: rules.revision });
    }
  }
  return matches[0];
}

/** Every reason one gate cannot be evaluated against the cards it names. */
export function gateFindings(hub: Pick<HubState, 'tasks' | 'boards'>, gate: CoordinationGate): CoordinationFinding[] {
  const findings: CoordinationFinding[] = [];
  const card = hub.tasks.find(task => task.id === gate.taskId);
  if (card === undefined) findings.push({ code: 'missing-task', message: 'Gate card ' + gate.taskId + ' no longer exists.', gateId: gate.id });
  else if (boardOfTask(hub as HubState, gate.taskId) === undefined) findings.push({ code: 'missing-board', message: 'Gate card ' + card.title + ' belongs to a board that no longer exists.', gateId: gate.id });
  else if (resolveCoordinationStage(boardOfTask(hub as HubState, gate.taskId)!, gate.stage) === undefined) findings.push({ code: 'missing-stage', message: 'Gate stage ' + gate.stage.columnId + ' no longer exists on the card\'s board.', gateId: gate.id });
  for (const prerequisite of gate.prerequisites) {
    const task = hub.tasks.find(value => value.id === prerequisite.taskId);
    if (task === undefined) findings.push({ code: 'missing-task', message: 'Milestone card ' + prerequisite.taskId + ' no longer exists.', gateId: gate.id });
    else {
      const board = boardOfTask(hub as HubState, prerequisite.taskId);
      if (board === undefined) findings.push({ code: 'missing-board', message: 'Milestone card ' + task.title + ' belongs to a board that no longer exists.', gateId: gate.id });
      else if (resolveCoordinationStage(board, prerequisite.stage) === undefined) findings.push({ code: 'missing-stage', message: 'Milestone stage ' + prerequisite.stage.columnId + ' no longer exists on the card\'s board.', gateId: gate.id });
    }
  }
  return findings;
}

/** The gates a plan enforces now, or the authored rules a draft would activate. */
function effectiveOrAuthoredGates(plan: CoordinationPlan): readonly CoordinationGate[] {
  return effectiveCoordinationRules(plan)?.gates ?? plan.gates;
}

/** Structural findings block every write; deadlocks are added by validation and block Start. */
export function structuralFindings(hub: HubState, plan: CoordinationPlan): CoordinationFinding[] {
  const findings: CoordinationFinding[] = [];
  if (!hub.tasks.some(task => task.id === plan.ownerTaskId)) findings.push({ code: 'missing-owner', message: 'The planning card no longer exists.' });
  for (const member of plan.members) {
    if (!hub.tasks.some(task => task.id === member)) findings.push({ code: 'missing-member', message: 'Plan member ' + member + ' no longer exists.' });
  }
  for (const gate of plan.gates) {
    if (gate.unlockContext.trim().length === 0) findings.push({ code: 'blank-paragraph', message: 'Gate ' + gate.id + ' has no paragraph.', gateId: gate.id });
    findings.push(...gateFindings(hub, gate));
  }
  // A stopped plan enforces its last active rules, not its edited pending ones, so a
  // rival is compared through the rules it actually applies now.
  for (const other of hub.coordination?.plans ?? []) {
    if (other.id === plan.id) continue;
    for (const gate of plan.gates) {
      for (const rival of effectiveOrAuthoredGates(other)) {
        if (rival.taskId !== gate.taskId || rival.stage.stageIdentity !== gate.stage.stageIdentity) continue;
        if (!findings.some(finding => finding.gateId === gate.id && finding.code === 'conflicting-gate')) {
          findings.push({ code: 'conflicting-gate', message: 'Another coordination plan already gates this card into that stage.', gateId: gate.id });
        }
      }
    }
  }
  return findings;
}

/**
 * The agent stages a member can be woken or released into that have no gate context:
 * its current stage and every stage reachable from it through authored routes. A
 * stage that runs a script or carries no instruction needs none, a finished member
 * and a member in a terminal stage are never woken, and each gate context is the
 * planner's only per-card instruction, so a missing one would leave the card with the
 * generic Start message alone.
 */
export function missingContextFindings(hub: HubState, plan: CoordinationPlan): CoordinationFinding[] {
  const findings: CoordinationFinding[] = [];
  for (const memberId of plan.members) {
    if (plan.finished?.[memberId] !== undefined) continue;
    const task = hub.tasks.find(value => value.id === memberId);
    const board = task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
    if (task === undefined || board === undefined) continue;
    if (!hasOnwardRoute(board.workflow, task.columnId)) continue;
    // Reachability is by stage id, not by stable identity: a stage the board never
    // identified cannot carry a gate, so it must be reported rather than skipped.
    const reachable = reachableColumnIds(board.workflow, task.columnId);
    for (const column of board.workflow.columns) {
      if (!reachable.has(column.id)) continue;
      if (stageKind(column) !== 'agent-instruction') continue;
      const identity = currentStageIdentity(board, column.id);
      if (identity !== undefined && plan.gates.some(gate => gate.taskId === memberId && gate.stage.stageIdentity === identity && gate.unlockContext.trim().length > 0)) continue;
      findings.push({
        code: 'missing-context',
        message: 'Member ' + task.title + ' (' + memberId + ') has no gate context for the stage ' + column.name + ' (' + column.id + ').',
        taskId: memberId,
        columnId: column.id,
      });
    }
  }
  return findings;
}

/** The stable identity key one card-and-stage entry uses in reachability. */
function entryKey(taskId: string, stageIdentity: string): string {
  return taskId + '\u0000' + stageIdentity;
}

/**
 * Every entry the Hub can actually achieve from verified placements, given every
 * effective gate in the Hub. Each card walks its own board's routes, and a gate may
 * name a card on any board. The walk is a monotone fixed point: an entry may be
 * added only when its gate prerequisites are already achieved, so a ring of gates
 * that each wait for the other never makes progress and is reported.
 */
export function achievableEntryFacts(hub: HubState, candidate?: CoordinationPlan): Set<string> {
  const gateIndex = new Map<string, CoordinationGate>();
  const remember = (gate: CoordinationGate): void => {
    const key = entryKey(gate.taskId, gate.stage.stageIdentity);
    if (!gateIndex.has(key)) gateIndex.set(key, gate);
  };
  // The revision under review is evaluated as if active, so its own gates are known.
  for (const gate of candidate?.gates ?? []) remember(gate);
  for (const plan of hub.coordination?.plans ?? []) {
    if (plan.id === candidate?.id) continue;
    const rules = effectiveCoordinationRules(plan);
    for (const gate of rules?.gates ?? []) remember(gate);
  }
  const achieved = new Set<string>();
  const tasks = hub.tasks.filter(task => hub.boards.some(board => board.id === task.boardId));
  for (const fact of hub.coordination?.entries ?? []) {
    if (tasks.some(task => task.id === fact.taskId)) achieved.add(entryKey(fact.taskId, fact.stageIdentity));
  }
  for (const task of tasks) {
    const board = hub.boards.find(value => value.id === task.boardId)!;
    const identity = currentStageIdentity(board, task.columnId) ?? task.columnId;
    achieved.add(entryKey(task.id, identity));
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const task of tasks) {
      const board = hub.boards.find(value => value.id === task.boardId)!;
      // A card walks forward from its current placement only. Its own historical
      // entries prove milestones but do not let it re-enter from a past stage.
      const queue = [task.columnId];
      const seen = new Set<string>();
      while (queue.length > 0) {
        const from = queue.shift()!;
        if (seen.has(from)) continue;
        seen.add(from);
        for (const next of ownedStageTargets(board.workflow, from)) {
          if (seen.has(next)) continue;
          // A future stage may not have an allocated identity yet. The column id is
          // the same fallback a placement would record, and an authored gate always
          // allocates its real identity first, so a gated target still matches.
          const identity = currentStageIdentity(board, next) ?? next;
          const gate = gateIndex.get(entryKey(task.id, identity));
          if (gate !== undefined && !gate.prerequisites.every(prerequisite => achieved.has(entryKey(prerequisite.taskId, prerequisite.stage.stageIdentity)))) continue;
          if (!achieved.has(entryKey(task.id, identity))) {
            achieved.add(entryKey(task.id, identity));
            changed = true;
          }
          queue.push(next);
        }
      }
    }
  }
  return achieved;
}

/**
 * Validate one plan for a read or a Start: structural findings plus the activation
 * findings that would make a gate impossible to satisfy. Reachability is the one
 * fixed point of every effective gate in the Hub, so a reciprocal pair of cards is
 * rejected only when it genuinely cannot make progress.
 */
export function validateCoordinationPlan(hub: HubState, plan: CoordinationPlan, options: { readonly maxParallel?: number; readonly nativeBusy?: (taskId: string) => boolean; readonly activationAt?: string; /** Compute the parallelism suggestions; they are never part of the findings. */ readonly suggestions?: boolean } = {}): CoordinationValidation {
  // One rule set for every state. An active plan is evaluated as the Start that would follow a Stop:
  // fresh wake facts, the members already woken kept as woken, and the frozen limit unless one is passed.
  // Start refuses on exactly these findings, so validation can never say valid where Start refuses.
  const structural = structuralFindings(hub, plan);
  const activation: CoordinationFinding[] = [];
  const achieved = achievableEntryFacts(hub, plan);
  for (const gate of plan.gates) {
    for (const prerequisite of gate.prerequisites) {
      if (achieved.has(entryKey(prerequisite.taskId, prerequisite.stage.stageIdentity))) continue;
      const task = hub.tasks.find(value => value.id === prerequisite.taskId);
      // A missing card is already a structural finding; reachability cannot add a second.
      if (task === undefined) continue;
      const board = boardOfTask(hub, prerequisite.taskId);
      const stage = board === undefined ? undefined : resolveCoordinationStage(board, prerequisite.stage);
      const cardLabel = task?.title ?? prerequisite.taskId;
      const stageLabel = stage?.name ?? prerequisite.stage.columnId;
      activation.push({
        code: 'unreachable-prerequisite',
        message: 'Gate ' + gate.id + ' can never be satisfied: ' + cardLabel + ' cannot achieve an entry into ' + stageLabel + ' under the effective gates in this Hub.',
        gateId: gate.id,
      });
    }
  }
  const maxParallel = options.maxParallel ?? effectiveMaxParallel(plan);
  {
    const analysis = wakeAnalysis(hub, plan, {
      maxParallel,
      activationId: 'validate',
      fresh: true,
      ...(options.nativeBusy === undefined ? {} : { nativeBusy: options.nativeBusy }),
      // Validation previews the next Start; the clock matches the activation clock Start will pass.
      activationAt: options.activationAt ?? new Date().toISOString(),
    });
    if (analysis.wakeable.length === 0 && !analysis.members.some(member => member.alreadyWoken)) {
      const reasons = analysis.members.length === 0
        ? 'the plan has no members'
        : analysis.members.map(member => member.taskId + ' (' + (member.reason ?? 'not wakeable') + ')').join(', ');
      activation.push({
        code: 'no-wakeable-member',
        message: 'No member of this plan can be woken: ' + reasons + '.',
      });
    }
    activation.push(...missingContextFindings(hub, plan));
    const findings = [...structural, ...activation];
    // A suggestion is a question, never a finding: it cannot block Start or change the verdict.
    const suggestions = options.suggestions === true && structural.length === 0
      ? parallelismSuggestions(hub, plan, maxParallel, {
        // Start activates the authored gates, so the suggestion reads the same revision.
        gates: plan.gates,
        identityOf: currentStageIdentity,
        proven: (taskId, stageIdentity) => achieved.has(entryKey(taskId, stageIdentity)) && reachedCoordinationStage(hub, taskId, stageIdentity),
      })
      : undefined;
    const extra = { members: analysis.members, assumedMaxParallel: maxParallel, ...(suggestions === undefined ? {} : { suggestions }) };
    return findings.length === 0 ? { ok: true, ...extra } : { ok: false, findings, ...extra };
  }
}

/**
 * The findings only the next Start acts on: a member without gate context and a plan with nobody to wake.
 * Validation reports them in every state, but a running plan is not broken by them, so the overview and
 * the list count the problems of the plan as it runs and leave these to validation.
 */
const START_ONLY_FINDING_CODES: ReadonlySet<string> = new Set(['missing-context', 'no-wakeable-member']);

/** The findings the overview and the list show for one plan: every finding, except the Start-only ones of a running plan. */
export function shownFindings(plan: CoordinationPlan, validation: CoordinationValidation): readonly CoordinationFinding[] {
  if (validation.ok) return [];
  return plan.state === 'active' ? validation.findings.filter(finding => !START_ONLY_FINDING_CODES.has(finding.code)) : validation.findings;
}

/** The moment a milestone entry was last proven, from the recorded entry facts. */
function milestoneProvenAt(hub: HubState, taskId: string, stageIdentity: string): string {
  let latest: string | undefined;
  for (const fact of hub.coordination?.entries ?? []) {
    if (fact.taskId !== taskId || fact.stageIdentity !== stageIdentity) continue;
    if (latest === undefined || fact.at > latest) latest = fact.at;
  }
  if (latest !== undefined) return latest;
  const task = hub.tasks.find(value => value.id === taskId);
  const board = task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
  if (task !== undefined && board !== undefined && currentStageIdentity(board, task.columnId) === stageIdentity) {
    return task.stageEntry?.enteredAt ?? task.updatedAt;
  }
  return '';
}

/** Whether one member counts as in progress: a non-initial, non-terminal stage or a transition toward one. */
function memberInProgress(board: Board, task: Pick<HubTask, 'columnId' | 'pendingTransition'>): boolean {
  const active = (columnId: string): boolean => columnId !== board.workflow.initialColumnId && hasOnwardRoute(board.workflow, columnId);
  if (active(task.columnId)) return true;
  const pending = task.pendingTransition?.columnId;
  return pending !== undefined && active(pending);
}

/**
 * Whether a card is only waiting in the slot queue: a held entry, or a request retained before the upgrade.
 * A member returning from a milestone block waits for a slot as soon as its milestones are proven, even
 * before the marker's stored hold is rewritten, so every queue reading sees the same contenders.
 */
function slotHeldWaiting(hub: Pick<HubState, 'tasks' | 'boards' | 'coordination'>, plan: CoordinationPlan, task: Pick<HubTask, 'id' | 'columnId' | 'pendingTransition' | 'heldEntry'>): boolean {
  if (task.heldEntry?.hold.reason === 'waiting-for-slot' || task.pendingTransition?.coordination?.reason === 'waiting-for-slot') return true;
  if (task.heldEntry?.mode !== 'resume' || task.heldEntry.cause !== 'milestone') return false;
  const owner = hub.tasks.find(value => value.id === task.id);
  const board = owner === undefined ? undefined : hub.boards.find(value => value.id === owner.boardId);
  return board !== undefined && !blockedByOwnStageGate(hub, plan, task, board);
}

/**
 * Whether a waiting card could take a free slot right now. A card that is paused, held by
 * an agent or the person, or waiting for an answer is not released by the pass, so it must
 * not keep the head of the queue while a slot stays free; it rejoins behind whoever took the
 * slot when it clears, exactly as a resumed card does. An unknown native fact keeps it eligible.
 */
function slotWaiterEligible(task: Pick<HubTask, 'id' | 'autoMode'>, nativeBusy?: (taskId: string) => boolean): boolean {
  if (task.autoMode?.hold !== undefined || task.autoMode?.pause !== undefined) return false;
  return nativeBusy?.(task.id) !== true;
}

/** Whether entering one stage makes a card occupy a slot: any stage with an onward route other than the initial baseline. */
function stageOccupiesSlot(board: Board, columnId: string): boolean {
  return columnId !== board.workflow.initialColumnId && hasOnwardRoute(board.workflow, columnId);
}

/** One member competing for a free slot, with the facts the single queue order reads. */
interface QueueContender {
  readonly taskId: string;
  readonly provenAt: string;
  readonly memberOrder: number;
  /** Present for a member returning because the milestone that blocked its own stage was proven: when it first started. */
  readonly startedAt?: string;
  /** Breaks a tie between a wake and an exit of the same member; a wake goes first. */
  readonly kind?: 'wake' | 'exit';
}

/**
 * The one total order of the slot queue, shared by the wake pass and the slot hold so two
 * evaluations of the same state name the same head. Members returning from a milestone block
 * started earlier than anyone who never started, so they go first, oldest start first; everyone
 * else keeps the earlier-proven-first order. Ties end in member order and then identifier.
 */
export function compareQueueContenders(left: QueueContender, right: QueueContender): number {
  if ((left.startedAt !== undefined) !== (right.startedAt !== undefined)) return left.startedAt !== undefined ? -1 : 1;
  if (left.startedAt !== undefined && right.startedAt !== undefined && left.startedAt !== right.startedAt) return left.startedAt < right.startedAt ? -1 : 1;
  if (left.startedAt === undefined && left.provenAt !== right.provenAt) return left.provenAt < right.provenAt ? -1 : 1;
  if (left.memberOrder !== right.memberOrder) return left.memberOrder - right.memberOrder;
  if (left.kind !== right.kind && left.kind !== undefined && right.kind !== undefined) return left.kind === 'wake' ? -1 : 1;
  return left.taskId.localeCompare(right.taskId);
}

/**
 * A card resumed after a pause is an ordinary resume and goes to the end of the queue, so a marker that was
 * written for a milestone block loses its priority and its start-time claim when the person resumes the card.
 */
export function demoteMilestoneReturn(task: Pick<HubTask, 'heldEntry'>, at: string): void {
  const held = task.heldEntry;
  if (held === undefined || held.cause !== 'milestone') return;
  delete held.cause;
  held.since = at;
}

/** When a member returning from a milestone block first started in this plan, or undefined for any other waiter. */
function returningStartedAt(plan: CoordinationPlan, task: Pick<HubTask, 'id' | 'heldEntry' | 'stageEntry' | 'updatedAt'>): string | undefined {
  if (task.heldEntry?.mode !== 'resume' || task.heldEntry.cause !== 'milestone') return undefined;
  const woken = plan.woken?.[task.id];
  if (woken !== undefined) return woken;
  return task.stageEntry === undefined ? task.heldEntry.since : new Date(task.stageEntry.enteredAt).toISOString();
}

/**
 * The members of one active plan that sit in a stage whose own gate waits for a milestone and
 * have no marker yet. The host marks each as a resumed entry so it gives the slot back and
 * returns through the queue; reading is cheap and writes nothing.
 */
export function blockedMembersToMark(hub: HubState): Array<{ readonly planId: string; readonly taskId: string }> {
  const found: Array<{ planId: string; taskId: string }> = [];
  for (const plan of hub.coordination?.plans ?? []) {
    if (plan.state !== 'active' || plan.lastActive?.activation === undefined) continue;
    for (const memberId of plan.members) {
      if (plan.finished?.[memberId] !== undefined) continue;
      const task = hub.tasks.find(value => value.id === memberId);
      const board = task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
      if (task === undefined || board === undefined || task.stageEntry === undefined) continue;
      if (task.heldEntry !== undefined || task.pendingTransition !== undefined || task.deferredFirstStart?.status === 'held') continue;
      if (!stageOccupiesSlot(board, task.columnId) || !blockedByOwnStageGate(hub, plan, task, board)) continue;
      found.push({ planId: plan.id, taskId: memberId });
    }
  }
  return found;
}

/** Mark one blocked member as a resumed entry that returns through the queue; false when it no longer qualifies. */
export function markBlockedMember(hub: HubState, planId: string, taskId: string, at: string): boolean {
  const plan = hub.coordination?.plans.find(value => value.id === planId);
  const task = hub.tasks.find(value => value.id === taskId);
  const board = task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
  if (plan === undefined || task === undefined || board === undefined || task.stageEntry === undefined || plan.state !== 'active') return false;
  if (task.heldEntry !== undefined || task.pendingTransition !== undefined) return false;
  if (!stageOccupiesSlot(board, task.columnId) || !blockedByOwnStageGate(hub, plan, task, board)) return false;
  const decision = evaluateCoordinationEntry(hub, board, task.id, task.columnId, { placed: true });
  if (decision.kind !== 'hold') return false;
  task.heldEntry = { entryId: task.stageEntry.id, columnId: task.columnId, hold: decision.hold, mode: 'resume', since: at, cause: 'milestone' };
  return true;
}

/**
 * The queue key of one waiting card: the later of the moment its gate's last milestone
 * was proven and the moment it started waiting. A card held on milestones started waiting
 * before they were proven, so it keeps the earlier-proven-first order; a card that asks
 * to enter or is resumed after its milestones were proven goes behind everyone waiting.
 */
function waitingProvenAt(hub: HubState, plan: CoordinationPlan, task: HubTask, fallback: string): string {
  const held = task.heldEntry;
  if (held === undefined) return fallback;
  const gate = held.hold.gateId === undefined ? undefined : plan.gates.find(value => value.id === held.hold.gateId);
  let proven = '';
  for (const prerequisite of gate?.prerequisites ?? []) {
    const at = milestoneProvenAt(hub, prerequisite.taskId, prerequisite.stage.stageIdentity);
    if (at > proven) proven = at;
  }
  return held.since > proven ? held.since : proven;
}

/**
 * Whether one member is not working right now: finished, paused or held by the person
 * or an agent, waiting for the person's answer, or retained by a gate or the slot
 * queue. Such a member gives its slot back and rejoins the queue when it resumes.
 * An unknown native fact never frees a slot: without the predicate the member counts.
 */
function memberIdle(plan: CoordinationPlan, task: Pick<HubTask, 'id' | 'autoMode' | 'pendingTransition' | 'heldEntry'>, nativeBusy?: (taskId: string) => boolean): boolean {
  if (plan.finished?.[task.id] !== undefined) return true;
  if (task.autoMode?.hold !== undefined || task.autoMode?.pause !== undefined) return true;
  if (task.pendingTransition?.coordination !== undefined || task.heldEntry !== undefined) return true;
  return nativeBusy?.(task.id) === true;
}

/**
 * Whether a gate of this plan guards the stage the member sits in and one of its milestones is
 * not proven. A member that only cannot leave its stage is not blocked: it is working. A
 * member that cannot yet do the work its own stage stands for is not working, so it gives its slot back.
 */
export function blockedByOwnStageGate(hub: Pick<HubState, 'tasks' | 'boards' | 'coordination'>, plan: CoordinationPlan, task: Pick<HubTask, 'id' | 'columnId'>, board: Pick<Board, 'workflow' | 'localStageIdentities'>): boolean {
  const identity = currentStageIdentity(board, task.columnId);
  if (identity === undefined) return false;
  // A running plan enforces its frozen rules; a draft or stopped plan is read as the Start that activates its authored gates.
  for (const gate of plan.state === 'active' ? effectiveCoordinationRules(plan)?.gates ?? plan.gates : plan.gates) {
    if (gate.taskId !== task.id || gate.stage.stageIdentity !== identity) continue;
    if (gate.prerequisites.some(prerequisite => !reachedCoordinationStage(hub, prerequisite.taskId, prerequisite.stage.stageIdentity))) return true;
  }
  return false;
}

/**
 * The one occupancy rule: a member occupies a slot while it is working in a stage that
 * is not its board's initial stage and has an onward route, or has an admitted
 * transition toward one, and the gate of that stage is not waiting for a milestone.
 * Start, validation, the wake pass, the slot hold, Stop, and both drawers all read this
 * function, so they cannot disagree about who is running. Unknown native facts never free a slot.
 */
export function memberOccupiesSlot(hub: Pick<HubState, 'tasks' | 'boards' | 'coordination'>, plan: CoordinationPlan, task: HubTask, board: Board, nativeBusy?: (taskId: string) => boolean): boolean {
  if (memberIdle(plan, task, nativeBusy)) return false;
  if (!memberInProgress(board, task)) return false;
  return !blockedByOwnStageGate(hub, plan, task, board);
}

/** How many members of one plan occupy a slot right now, excluding the slot queue itself. */
export function coordinationInProgress(hub: Pick<HubState, 'tasks' | 'boards'>, plan: CoordinationPlan, ignoreTaskId?: string, nativeBusy?: (taskId: string) => boolean): number {
  let count = 0;
  for (const memberId of plan.members) {
    if (memberId === ignoreTaskId) continue;
    const task = hub.tasks.find(value => value.id === memberId);
    const board = task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
    if (task === undefined || board === undefined) continue;
    if (memberOccupiesSlot(hub, plan, task, board, nativeBusy)) count += 1;
  }
  return count;
}

/** The woken initial-stage members of one activation that still reserve a slot. */
export function coordinationReservedSet(hub: Pick<HubState, 'tasks' | 'boards'>, plan: CoordinationPlan, activationId?: string, ignoreTaskId?: string, nativeBusy?: (taskId: string) => boolean): Set<string> {
  const reserved = new Set<string>();
  const activation = plan.lastActive?.activation;
  if (activation === undefined || (activationId !== undefined && activation.id !== activationId)) return reserved;
  for (const wake of plan.lastActive?.wakes ?? []) {
    if (plan.finished?.[wake.taskId] !== undefined) continue;
    const task = hub.tasks.find(value => value.id === wake.taskId);
    const board = task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
    if (task === undefined || board === undefined) continue;
    if (task.columnId !== board.workflow.initialColumnId) continue;
    // A woken member that is paused, waiting for the person, or retained by a gate or
    // the queue gives its reservation back; it contends again when it can move.
    if (memberIdle(plan, task, nativeBusy)) continue;
    // Evaluating one member's own exit ignores its pending transition: it still holds
    // the reservation the wake gave it until the exit actually places.
    if (wake.taskId === ignoreTaskId) {
      reserved.add(task.id);
      continue;
    }
    if (memberInProgress(board, task)) continue;
    reserved.add(task.id);
  }
  return reserved;
}

/** The plan's slots in use out of its effective limit. */
export function coordinationPlanSlots(hub: Pick<HubState, 'tasks' | 'boards'>, plan: CoordinationPlan, nativeBusy?: (taskId: string) => boolean): CoordinationSlots {
  const used = coordinationInProgress(hub, plan, undefined, nativeBusy);
  const reserved = coordinationReservedSet(hub, plan, plan.lastActive?.activation?.id, undefined, nativeBusy).size;
  return { used: used + reserved, limit: effectiveMaxParallel(plan), ...(reserved === 0 ? {} : { reserved }) };
}

/** One wake-analysis option set; Start, validation, and the reconciliation pass share it. */
export interface WakeAnalysisOptions {
  readonly nativeBusy?: (taskId: string) => boolean;
  readonly maxParallel?: number;
  readonly activationId?: string;
  /** Ignore existing wake records and reservations, as a fresh Start and validation do. */
  readonly fresh?: boolean;
  /** The activation clock a fresh Start will use, so validation ranks gate-less members the same way. */
  readonly activationAt?: string;
  /** Evaluate one member's own exit as if it had no pending transition. */
  readonly ignoreTaskId?: string;
}

/**
 * Where a gate's paragraph was already delivered to one card, across every activation:
 * the plan's explicit ledger, then any committed release, then the wake records it kept.
 */
export function deliveredGatesForMember(hub: Pick<HubState, 'coordination'>, plan: CoordinationPlan, taskId: string): Map<string, 'wake' | 'entry'> {
  const delivered = new Map<string, 'wake' | 'entry'>();
  for (const [gateId, via] of Object.entries(plan.delivered?.[taskId] ?? {})) delivered.set(gateId, via);
  for (const release of hub.coordination?.releases ?? []) {
    if (release.planId !== plan.id || release.taskId !== taskId) continue;
    if (delivered.has(release.gateId)) continue;
    delivered.set(release.gateId, release.paragraphDelivered === 'wake' ? 'wake' : 'entry');
  }
  for (const wake of plan.lastActive?.wakes ?? []) {
    if (wake.taskId !== taskId) continue;
    for (const gateId of wake.gateIdsDelivered) if (!delivered.has(gateId)) delivered.set(gateId, 'wake');
  }
  return delivered;
}

/** Record that one member was woken by this plan; the first wake keeps its time. */
function recordMemberWoken(plan: CoordinationPlan, taskId: string, at: string): void {
  if (plan.woken?.[taskId] !== undefined) return;
  plan.woken = { ...(plan.woken ?? {}), [taskId]: at };
}

/** Record one gate's first delivery in the plan ledger; a repeated record changes nothing. */
function recordGateDelivery(plan: CoordinationPlan, taskId: string, gateId: string, via: 'wake' | 'entry'): void {
  if (plan.delivered?.[taskId]?.[gateId] !== undefined) return;
  plan.delivered = {
    ...(plan.delivered ?? {}),
    [taskId]: { ...(plan.delivered?.[taskId] ?? {}), [gateId]: via },
  };
}

/** The moment the last prerequisite of the gates toward directly reachable stages was proven. */
function memberProvenAt(hub: HubState, plan: CoordinationPlan, taskId: string, gates: readonly CoordinationGate[], activationAt: string, reachable: ReadonlySet<string>): string {
  let latest: string | undefined;
  let hasPrerequisite = false;
  for (const gate of gates) {
    if (gate.taskId !== taskId || !reachable.has(gate.stage.stageIdentity)) continue;
    for (const prerequisite of gate.prerequisites) {
      hasPrerequisite = true;
      if (!reachedCoordinationStage(hub, prerequisite.taskId, prerequisite.stage.stageIdentity)) continue;
      const at = milestoneProvenAt(hub, prerequisite.taskId, prerequisite.stage.stageIdentity);
      if (at !== '' && (latest === undefined || at > latest)) latest = at;
    }
  }
  if (!hasPrerequisite) return activationAt;
  return latest ?? activationAt;
}

/** The stage identities reachable by one configured route from one stage. */
function directReachableIdentities(board: Board, columnId: string): Set<string> {
  const identities = new Set<string>();
  for (const target of ownedStageTargets(board.workflow, columnId)) {
    identities.add(currentStageIdentity(board, target) ?? target);
  }
  return identities;
}

/** The gates of one member that guard a destination directly reachable from its stage. */
function directReachableGates(plan: CoordinationPlan, taskId: string, reachable: ReadonlySet<string>): CoordinationGate[] {
  return plan.gates.filter(gate => gate.taskId === taskId && reachable.has(gate.stage.stageIdentity));
}

/**
 * Compute which members of one plan can be woken now, with a reason per member that
 * cannot. Pure: it reads only the Hub state and an optional pending-user predicate.
 * Start, validation, and the reconciliation pass all use this one rule set.
 */
export function wakeAnalysis(hub: HubState, plan: CoordinationPlan, options: WakeAnalysisOptions = {}): CoordinationWakeAnalysis {
  const gates = plan.gates;
  const limit = options.maxParallel ?? effectiveMaxParallel(plan);
  const activation = plan.lastActive?.activation;
  const currentActivation = !options.fresh && activation !== undefined && (options.activationId === undefined || options.activationId === activation.id);
  const existingWakes = currentActivation ? plan.lastActive?.wakes ?? [] : [];
  // A member woken in an earlier activation of this plan keeps its place: Stop followed by
  // Start sends it nothing, unless the planner reopened it (which clears the ledger entry).
  const alreadyWokenSet = new Set([...existingWakes.map(wake => wake.taskId), ...Object.keys(plan.woken ?? {})]);
  const reservedSet = currentActivation ? coordinationReservedSet(hub, plan, activation!.id, options.ignoreTaskId, options.nativeBusy) : new Set<string>();
  const inProgress = coordinationInProgress(hub, plan, options.ignoreTaskId, options.nativeBusy);
  const activationAt = options.activationAt ?? activation?.at ?? plan.updatedAt;
  const activationId = options.activationId ?? activation?.id;

  interface MemberState {
    readonly taskId: string;
    readonly memberOrder: number;
    stageAtWake?: string;
    gateIds: string[];
    provenAt?: string;
    reason?: CoordinationWakeMember['reason'];
    wakeable: boolean;
    alreadyWoken: boolean;
    inProgress: boolean;
    initial: boolean;
  }
  const states: MemberState[] = [];
  const initialCandidates = new Map<string, MemberState>();

  for (const [memberOrder, memberId] of plan.members.entries()) {
    const task = hub.tasks.find(value => value.id === memberId);
    const board = task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
    const state: MemberState = {
      taskId: memberId,
      memberOrder,
      gateIds: [],
      wakeable: false,
      alreadyWoken: alreadyWokenSet.has(memberId),
      inProgress: false,
      initial: false,
      ...(task === undefined ? {} : { stageAtWake: task.columnId }),
    };
    states.push(state);
    if (task === undefined || board === undefined) { state.reason = 'terminal'; continue; }
    const workflow = board.workflow;
    const column = workflow.columns.find(value => value.id === task.columnId);
    state.initial = task.columnId === workflow.initialColumnId;
    if (plan.finished?.[memberId] !== undefined) { state.reason = 'finished'; continue; }
    // A card whose entry the plan holds already has its instruction owed: it is waiting
    // for its turn, not free to be woken with the generic message.
    if (task.heldEntry !== undefined) { state.reason = slotHeldWaiting(hub, plan, task) ? 'no-slot' : 'gate-pending'; continue; }
    if (options.nativeBusy?.(memberId) === true) { state.reason = 'pending-user'; continue; }
    if (task.operation !== null && task.operation !== undefined) { state.reason = 'busy'; continue; }
    if (task.pendingTransition !== undefined) { state.reason = 'busy'; continue; }
    if (task.autoMode?.hold !== undefined || task.autoMode?.pause !== undefined) { state.reason = 'paused'; continue; }
    const project = hub.projects.find(value => value.id === task.projectId);
    if (project?.operation !== undefined) { state.reason = 'relocating'; continue; }
    if (column === undefined) { state.reason = 'terminal'; continue; }
    if (column.scripted !== undefined) { state.reason = 'scripted'; continue; }
    if (!hasOnwardRoute(workflow, task.columnId)) {
      state.reason = state.initial ? 'no-route' : 'terminal';
      continue;
    }
    state.inProgress = memberInProgress(board, { columnId: task.columnId });
    // The stage the card is woken in carries the planner's context for it: the gate that
    // guards that very stage. It is delivered with the wake, once, so the card knows what
    // to do there without waiting for an entry that already happened.
    const currentIdentity = currentStageIdentity(board, task.columnId);
    // A planned creation whose first execution the plan retains has an entry into this very stage
    // still to come: that release delivers the context, so the wake must not take it first.
    const entryStillOwed = task.deferredFirstStart !== undefined && task.deferredFirstStart.columnId === task.columnId
      && (task.deferredFirstStart.status === 'held' || task.deferredFirstStart.status === 'released');
    const currentStageGates = currentIdentity === undefined || entryStillOwed ? [] : plan.gates.filter(gate => gate.taskId === memberId && gate.stage.stageIdentity === currentIdentity);
    if (!state.initial) {
      const delivered = deliveredGatesForMember(hub, plan, memberId);
      state.gateIds = currentStageGates.filter(gate => !delivered.has(gate.id) && gate.unlockContext.trim().length > 0).map(gate => gate.id);
      if (state.alreadyWoken) continue;
      state.wakeable = true;
      continue;
    }
    const reachable = directReachableIdentities(board, task.columnId);
    if (reachable.size === 0) { state.reason = 'no-route'; continue; }
    const reachableGates = directReachableGates(plan, memberId, reachable);
    let gatePending = false;
    for (const gate of reachableGates) {
      if (gateFindings(hub, gate).length > 0
        || !gate.prerequisites.every(prerequisite => reachedCoordinationStage(hub, prerequisite.taskId, prerequisite.stage.stageIdentity))) {
        gatePending = true;
        break;
      }
    }
    if (gatePending) { state.reason = 'gate-pending'; continue; }
    const alreadyDelivered = deliveredGatesForMember(hub, plan, memberId);
    // A card still in its first stage is woken there and never "enters" it, so the planner's
    // context for that stage travels with the wake, followed by the context of what it can reach.
    const wakeGates = [...currentStageGates.filter(gate => gate.unlockContext.trim().length > 0), ...reachableGates];
    state.gateIds = [...new Set(wakeGates.map(gate => gate.id))].filter(gateId => !alreadyDelivered.has(gateId));
    state.provenAt = memberProvenAt(hub, plan, memberId, gates, activationAt, reachable);
    if (state.alreadyWoken) continue;
    initialCandidates.set(memberId, state);
  }

  // Slot queue: waiting initial-stage members and already-declared slot-held exits,
  // ordered by when their last milestone was proven, then by member order.
  const freeSlots = Math.max(0, limit - inProgress - reservedSet.size);
  const contenders: Array<QueueContender & { readonly state: MemberState; readonly kind: 'wake' | 'exit' }> = [];
  for (const state of initialCandidates.values()) {
    contenders.push({ state, taskId: state.taskId, kind: 'wake', provenAt: state.provenAt ?? activationAt, memberOrder: state.memberOrder });
  }
  for (const [memberOrder, memberId] of plan.members.entries()) {
    if (initialCandidates.has(memberId) || alreadyWokenSet.has(memberId) || reservedSet.has(memberId)) continue;
    if (plan.finished?.[memberId] !== undefined) continue;
    const task = hub.tasks.find(value => value.id === memberId);
    const board = task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
    if (task === undefined || board === undefined) continue;
    if (!slotHeldWaiting(hub, plan, task) || !slotWaiterEligible(task, options.nativeBusy)) continue;
    const reachable = directReachableIdentities(board, task.columnId);
    const provenAt = waitingProvenAt(hub, plan, task, memberProvenAt(hub, plan, memberId, gates, activationAt, reachable));
    const startedAt = returningStartedAt(plan, task);
    contenders.push({ state: { taskId: memberId, memberOrder, gateIds: [], wakeable: false, alreadyWoken: false, inProgress: false, initial: true, reason: 'no-slot' }, taskId: memberId, kind: 'exit', provenAt, memberOrder, ...(startedAt === undefined ? {} : { startedAt }) });
  }
  contenders.sort(compareQueueContenders);
  let available = freeSlots;
  for (const contender of contenders) {
    if (contender.kind === 'exit') {
      if (available > 0) available -= 1;
      continue;
    }
    if (available <= 0) {
      contender.state.reason = 'no-slot';
      continue;
    }
    contender.state.wakeable = true;
    available -= 1;
  }

  const members: CoordinationWakeMember[] = states.map(state => ({
    taskId: state.taskId,
    wakeable: state.wakeable,
    ...(state.reason === undefined ? {} : { reason: state.reason }),
    alreadyWoken: state.alreadyWoken,
    gateIds: [...state.gateIds],
    ...(state.stageAtWake === undefined ? {} : { stageAtWake: state.stageAtWake }),
    inProgress: state.inProgress,
    ...(state.provenAt === undefined ? {} : { provenAt: state.provenAt }),
    memberOrder: state.memberOrder,
  }));
  const wakeable = members.filter(member => member.wakeable);
  const skipped = members.filter(member => !member.wakeable && !member.alreadyWoken && member.reason !== undefined);
  return {
    planId: plan.id,
    planRevision: plan.revision,
    ...(activationId === undefined ? {} : { activationId }),
    limit,
    inProgress,
    reserved: reservedSet.size,
    wakeCap: Math.max(0, limit - inProgress - reservedSet.size),
    slots: { used: inProgress + reservedSet.size, limit, ...(reservedSet.size === 0 ? {} : { reserved: reservedSet.size }) },
    members,
    wakeable,
    skipped,
  };
}

/** Add one wake record per newly wakeable member of an active activation; returns the added wakes. */
export function recordCoordinationWakes(hub: HubState, planId: string, options: WakeAnalysisOptions, deps: OperationDeps): CoordinationWake[] {
  const plan = requireCoordinationPlan(hub, planId);
  const activation = plan.lastActive?.activation;
  if (plan.state !== 'active' || activation === undefined) return [];
  const analysis = wakeAnalysis(hub, plan, { ...options, maxParallel: activation.maxParallel, activationId: activation.id, fresh: false });
  if (analysis.wakeable.length === 0) return [];
  const at = deps.now();
  const added: CoordinationWake[] = analysis.wakeable.map(member => ({
    taskId: member.taskId,
    at,
    gateIdsDelivered: [...member.gateIds],
    stageAtWake: member.stageAtWake ?? '',
    confirmed: false,
  }));
  plan.lastActive = {
    ...plan.lastActive!,
    wakes: [...(plan.lastActive!.wakes ?? []), ...added],
  };
  for (const wake of added) { recordMemberWoken(plan, wake.taskId, at); for (const gateId of wake.gateIdsDelivered) recordGateDelivery(plan, wake.taskId, gateId, 'wake'); }
  plan.updatedAt = at;
  hub.updatedAt = at;
  return added;
}

/** Confirm one wake delivery; a replayed confirmation writes nothing. */
export function settleCoordinationWake(hub: HubState, planId: string, activationId: string, taskId: string, sessionId?: string): boolean {
  const plan = (hub.coordination?.plans ?? []).find(value => value.id === planId);
  const wake = plan?.lastActive?.activation?.id === activationId ? plan.lastActive.wakes?.find(value => value.taskId === taskId) : undefined;
  if (plan === undefined || wake === undefined || wake.confirmed) return false;
  const mutable = wake as { confirmed: boolean; deliveredAt?: string; sessionId?: string };
  mutable.confirmed = true;
  mutable.deliveredAt = new Date().toISOString();
  if (sessionId !== undefined) mutable.sessionId = sessionId;
  plan.updatedAt = mutable.deliveredAt;
  return true;
}

/** Drop a wake record whose member no longer qualifies (finished before delivery). */
export function dropCoordinationWake(hub: HubState, planId: string, activationId: string, taskId: string): boolean {
  const plan = (hub.coordination?.plans ?? []).find(value => value.id === planId);
  if (plan?.lastActive?.activation?.id !== activationId) return false;
  const wakes = plan.lastActive.wakes ?? [];
  const dropped = wakes.find(value => value.taskId === taskId);
  if (dropped === undefined) return false;
  plan.lastActive = { ...plan.lastActive, wakes: wakes.filter(value => value.taskId !== taskId) };
  // A wake that never reached a finished member must not keep it marked as woken.
  if (plan.woken !== undefined) { delete plan.woken[taskId]; if (Object.keys(plan.woken).length === 0) delete plan.woken; }
  // A wake that never reached a finished member must not keep its paragraph marked delivered.
  const memberLedger = plan.delivered?.[taskId];
  if (memberLedger !== undefined) {
    for (const gateId of dropped.gateIdsDelivered) delete memberLedger[gateId];
    if (Object.keys(memberLedger).length === 0) {
      const { [taskId]: _removed, ...rest } = plan.delivered!;
      if (Object.keys(rest).length === 0) delete plan.delivered;
      else plan.delivered = rest;
    }
  }
  return true;
}

/** Confirm one Stop halt delivery; a replayed confirmation writes nothing. */
export function settleCoordinationHalt(hub: HubState, planId: string, stopId: string, taskId: string, sessionId?: string): boolean {
  const plan = (hub.coordination?.plans ?? []).find(value => value.id === planId);
  const halt = plan?.halts?.find(value => value.stopId === stopId && value.taskId === taskId);
  if (plan === undefined || halt === undefined || halt.confirmed) return false;
  const mutable = halt as { confirmed: boolean; deliveredAt?: string; sessionId?: string };
  mutable.confirmed = true;
  mutable.deliveredAt = new Date().toISOString();
  if (sessionId !== undefined) mutable.sessionId = sessionId;
  return true;
}

/** Drop a halt record whose member no longer qualifies (finished before delivery). */
export function dropCoordinationHalt(hub: HubState, planId: string, stopId: string, taskId: string): boolean {
  const plan = (hub.coordination?.plans ?? []).find(value => value.id === planId);
  if (plan?.halts === undefined) return false;
  const remaining = plan.halts.filter(value => !(value.stopId === stopId && value.taskId === taskId));
  if (remaining.length === plan.halts.length) return false;
  plan.halts = remaining;
  return true;
}

/** Every stage id a card can still reach from one stage, itself included, through its authored routes. */
function reachableColumnIds(workflow: Board['workflow'], fromColumnId: string): Set<string> {
  const seen = new Set<string>();
  const queue = [fromColumnId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const next of ownedStageTargets(workflow, current)) if (!seen.has(next)) queue.push(next);
  }
  return seen;
}

/** Every stable stage identity a card can still reach from one stage through its authored routes. */
export function reachableStageIdentities(board: Pick<Board, 'workflow' | 'localStageIdentities'>, fromColumnId: string): Set<string> {
  const identities = new Set<string>();
  const seen = new Set<string>();
  const queue = [fromColumnId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (seen.has(current)) continue;
    seen.add(current);
    const identity = currentStageIdentity(board, current);
    if (identity !== undefined) identities.add(identity);
    for (const next of ownedStageTargets(board.workflow, current)) if (!seen.has(next)) queue.push(next);
  }
  return identities;
}

/**
 * The slot hold one active plan imposes on one entry, if any. It applies to the entry
 * into any stage that makes the card occupy a slot, whatever stage the card leaves.
 */
function slotHoldForPlan(hub: HubState, plan: CoordinationPlan, board: Board, task: HubTask, columnId: string, nativeBusy?: (taskId: string) => boolean): CoordinationHold | undefined {
  const activation = plan.lastActive?.activation;
  if (activation === undefined) return undefined;
  // A woken member consumes its own reservation when it moves; only other slots count.
  const reserved = coordinationReservedSet(hub, plan, activation.id, task.id, nativeBusy);
  if (reserved.has(task.id)) return undefined;
  const holdForSlot = (): CoordinationHold => ({
    planId: plan.id, planRevision: effectiveCoordinationRules(plan)?.revision ?? plan.revision,
    planState: 'active', missing: [], reason: 'waiting-for-slot', at: new Date().toISOString(),
  });
  const free = Math.max(0, activation.maxParallel - coordinationInProgress(hub, plan, task.id, nativeBusy) - reserved.size);
  if (free <= 0) return holdForSlot();
  const analysis = wakeAnalysis(hub, plan, { maxParallel: activation.maxParallel, activationId: activation.id, ignoreTaskId: task.id, ...(nativeBusy === undefined ? {} : { nativeBusy }) });
  const contenders: QueueContender[] = [];
  for (const member of analysis.members) {
    if (member.taskId === task.id || member.alreadyWoken) continue;
    if (member.provenAt !== undefined && (member.wakeable || member.reason === 'no-slot')) {
      contenders.push({ taskId: member.taskId, provenAt: member.provenAt, memberOrder: member.memberOrder });
    }
  }
  for (const [memberOrder, memberId] of plan.members.entries()) {
    if (memberId === task.id || reserved.has(memberId) || plan.finished?.[memberId] !== undefined) continue;
    if (contenders.some(value => value.taskId === memberId)) continue;
    const other = hub.tasks.find(value => value.id === memberId);
    const otherBoard = other === undefined ? undefined : hub.boards.find(value => value.id === other.boardId);
    if (other === undefined || otherBoard === undefined) continue;
    if (!slotHeldWaiting(hub, plan, other) || !slotWaiterEligible(other, nativeBusy)) continue;
    const reachable = directReachableIdentities(otherBoard, other.columnId);
    const startedAt = returningStartedAt(plan, other);
    contenders.push({
      taskId: memberId,
      provenAt: waitingProvenAt(hub, plan, other, memberProvenAt(hub, plan, memberId, plan.gates, activation.at, reachable)),
      memberOrder,
      ...(startedAt === undefined ? {} : { startedAt }),
    });
  }
  if (!contenders.some(value => value.taskId === task.id)) {
    const reachable = directReachableIdentities(board, task.columnId);
    const startedAt = returningStartedAt(plan, task);
    contenders.push({
      taskId: task.id,
      provenAt: memberProvenAt(hub, plan, task.id, plan.gates, activation.at, reachable),
      memberOrder: plan.members.indexOf(task.id) < 0 ? plan.members.length : plan.members.indexOf(task.id),
      ...(startedAt === undefined ? {} : { startedAt }),
    });
  }
  contenders.sort(compareQueueContenders);
  return contenders[0]?.taskId === task.id ? undefined : holdForSlot();
}

/**
 * A resumed card returns to the work it gave its slot up for. When its active plan has no
 * free slot for it now, the card goes to the end of the queue: its current entry is held
 * waiting for a slot and nothing running is interrupted. Returns the marker to write, or
 * undefined when the card may continue at once.
 */
export function resumeHold(hub: HubState, taskId: string, at: string, nativeBusy?: (taskId: string) => boolean): { plan: CoordinationPlan; hold: CoordinationHold } | undefined {
  const task = hub.tasks.find(value => value.id === taskId);
  const board = task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
  if (task === undefined || board === undefined || task.stageEntry === undefined) return undefined;
  if (task.heldEntry !== undefined || task.pendingTransition !== undefined) return undefined;
  if (!stageOccupiesSlot(board, task.columnId)) return undefined;
  for (const plan of hub.coordination?.plans ?? []) {
    const activation = plan.lastActive?.activation;
    if (plan.state !== 'active' || activation === undefined || !plan.members.includes(taskId) || plan.finished?.[taskId] !== undefined) continue;
    const others = coordinationInProgress(hub, plan, taskId, nativeBusy) + coordinationReservedSet(hub, plan, activation.id, taskId, nativeBusy).size;
    if (others < activation.maxParallel) continue;
    return { plan, hold: { planId: plan.id, planRevision: effectiveCoordinationRules(plan)?.revision ?? plan.revision, planState: 'active', missing: [], reason: 'waiting-for-slot', at } };
  }
  return undefined;
}

/**
 * The decision one authorized entry faces before placement: no gate, a retained
 * request, or a release carrying the frozen paragraph of the governing revision.
 */
export function evaluateCoordinationEntry(hub: HubState, board: Board, taskId: string, columnId: string, options: { readonly nativeBusy?: (taskId: string) => boolean; /** The card is already placed in the destination and its entry is held: evaluate its release. */ readonly placed?: boolean } = {}): CoordinationDecision {
  const task = hub.tasks.find(value => value.id === taskId);
  const governing = governingCoordinationGate(hub, board, taskId, columnId);
  let gateIssues: CoordinationFinding[] = [];
  const missing: Array<{ prerequisiteId: string; taskId: string; stageIdentity: string }> = [];
  if (governing !== undefined) {
    const { plan, gate, revision } = governing;
    gateIssues = gateFindings(hub, gate);
    for (const prerequisite of gate.prerequisites) {
      if (reachedCoordinationStage(hub, prerequisite.taskId, prerequisite.stage.stageIdentity)) continue;
      missing.push({ prerequisiteId: prerequisite.id, taskId: prerequisite.taskId, stageIdentity: prerequisite.stage.stageIdentity });
    }
    if (plan.state !== 'active' || gateIssues.length > 0 || missing.length > 0) {
      const hold: CoordinationHold = {
        planId: plan.id, gateId: gate.id, planRevision: revision,
        planState: plan.state === 'active' ? 'active' : 'stopped', missing, at: new Date().toISOString(),
      };
      return { kind: 'hold', hold, gate, planId: plan.id, planRevision: revision, issues: gateIssues };
    }
  }
  // The limit applies to the entry into any stage that makes the card occupy a slot, so
  // a card that moves between later stages is queued like one that leaves the first.
  const occupying = task !== undefined && (task.columnId !== columnId || options.placed === true) && stageOccupiesSlot(board, columnId);
  if (occupying && task !== undefined) {
    const candidates = [...(hub.coordination?.plans ?? [])]
      .filter(plan => plan.state === 'active' && plan.lastActive?.activation !== undefined && plan.members.includes(taskId))
      .sort((left, right) => left.id.localeCompare(right.id));
    if (governing !== undefined) {
      const index = candidates.findIndex(plan => plan.id === governing.plan.id);
      if (index > 0) {
        const [preferred] = candidates.splice(index, 1);
        candidates.unshift(preferred!);
      }
    }
    for (const plan of candidates) {
      const gate = governing !== undefined && governing.plan.id === plan.id ? governing.gate : undefined;
      const slotHold = slotHoldForPlan(hub, plan, board, task, columnId, options.nativeBusy);
      if (slotHold !== undefined) {
        const hold: CoordinationHold = gate === undefined ? slotHold : { ...slotHold, gateId: gate.id };
        return {
          kind: 'hold', hold, ...(gate === undefined ? {} : { gate }),
          planId: plan.id, planRevision: effectiveCoordinationRules(plan)?.revision ?? plan.revision,
          issues: gate === undefined ? [] : gateIssues,
        };
      }
    }
  }
  if (governing === undefined) return { kind: 'none' };
  const { plan, gate, revision } = governing;
  const delivered = deliveredGatesForMember(hub, plan, taskId).get(gate.id);
  const paragraphDelivered = delivered === 'wake' ? 'wake' : delivered === undefined ? 'entry' : 'earlier';
  return {
    kind: 'release', planId: plan.id, gateId: gate.id, planRevision: revision,
    paragraph: gate.unlockContext, paragraphDelivered, gate,
  };
}
/** Whether two holds state the same facts, ignoring the moment they were evaluated. */
export function sameCoordinationHold(current: CoordinationHold | undefined, next: CoordinationHold): boolean {
  if (current === undefined) return false;
  return current.planId === next.planId && current.gateId === next.gateId
    && current.planRevision === next.planRevision && current.planState === next.planState
    && current.reason === next.reason
    && current.missing.length === next.missing.length
    && current.missing.every((value, index) => value.prerequisiteId === next.missing[index]?.prerequisiteId
      && value.taskId === next.missing[index]?.taskId && value.stageIdentity === next.missing[index]?.stageIdentity);
}

/** One historical release list, in commit order. */
export function releasesOfTask(hub: Pick<HubState, 'coordination'>, taskId: string): readonly CoordinationRelease[] {
  return (hub.coordination?.releases ?? []).filter(release => release.taskId === taskId);
}

/** Commit one release for an entry: the frozen revision, the paragraph, and its initial outcome. */
export function commitCoordinationRelease(hub: HubState, release: Omit<CoordinationRelease, 'id' | 'at'>, deps: OperationDeps): CoordinationRelease {
  const state = (hub.coordination ??= { plans: [], entries: [], releases: [] });
  const stored: CoordinationRelease = { ...release, id: deps.id(), at: deps.now() };
  state.releases.push(stored);
  const plan = state.plans.find(value => value.id === release.planId);
  if (plan !== undefined) {
    const via = release.paragraphDelivered === 'wake' ? 'wake' : release.paragraphDelivered === 'entry' || release.paragraphDelivered === undefined ? 'entry' : undefined;
    if (via !== undefined) recordGateDelivery(plan, release.taskId, release.gateId, via);
  }
  const limit = COORDINATION_LIMITS.releasesPerPlan * COORDINATION_LIMITS.plansPerHub;
  while (state.releases.length > limit) state.releases.shift();
  return stored;
}

/** Apply one delivery or entry outcome to the committed release it belongs to. */
export function settleCoordinationRelease(hub: HubState, releaseId: string, outcome: CoordinationRelease['outcome'], sessionId?: string): CoordinationRelease | undefined {
  const release = (hub.coordination?.releases ?? []).find(value => value.id === releaseId);
  if (release === undefined) return undefined;
  if (release.outcome === 'confirmed' && outcome !== 'confirmed') return release;
  release.outcome = outcome;
  if (sessionId !== undefined) release.sessionId = sessionId;
  if (outcome === 'confirmed') release.deliveredAt = new Date().toISOString();
  return release;
}

/** Every gate a plan holds for one card, with its milestones, issues, and release history. */
export function coordinationGatesOfTask(hub: HubState, board: Board, taskId: string): CoordinationGateView[] {
  const views: CoordinationGateView[] = [];
  const achievable = achievableEntryFacts(hub);
  for (const plan of hub.coordination?.plans ?? []) {
    const rules = effectiveCoordinationRules(plan);
    if (rules === undefined) continue;
    for (const gate of rules.gates) {
      if (gate.taskId !== taskId) continue;
      const destination = resolveCoordinationStage(board, gate.stage);
      const milestones: CoordinationMilestoneView[] = gate.prerequisites.map(prerequisite => {
        const task = hub.tasks.find(value => value.id === prerequisite.taskId);
        const prerequisiteBoard = boardOfTask(hub, prerequisite.taskId);
        const stage = prerequisiteBoard === undefined ? undefined : resolveCoordinationStage(prerequisiteBoard, prerequisite.stage);
        const reached = reachedCoordinationStage(hub, prerequisite.taskId, prerequisite.stage.stageIdentity);
        return {
          prerequisiteId: prerequisite.id,
          taskId: prerequisite.taskId,
          ...(task === undefined ? {} : { title: task.title }),
          stageIdentity: prerequisite.stage.stageIdentity,
          ...(stage === undefined ? {} : { stageName: stage.name }),
          reached,
          reachable: reached || achievable.has(prerequisite.taskId + '\u0000' + prerequisite.stage.stageIdentity),
          invalid: task === undefined || stage === undefined,
        };
      });
      const issues = gateFindings(hub, gate).map(finding => finding.message);
      // Only a retained request is a hold: a gated entry, a scripted refusal, or a
      // planned first start whose initial stage this gate guards.
      const card = hub.tasks.find(value => value.id === taskId);
      const coordination = card?.pendingTransition?.coordination;
      const held = coordination?.gateId === gate.id
        || (card?.scripted?.hold?.code === 'coordination-gate' && card.scripted.hold.coordination?.gateId === gate.id)
        || (card?.deferredFirstStart?.status === 'held' && card.stageEntry?.stageIdentity === gate.stage.stageIdentity);
      const edited = plan.state === 'stopped' && plan.lastActive !== undefined && plan.revision !== plan.lastActive.revision;
      const authored = edited ? plan.gates.find(value => value.id === gate.id) : undefined;
      const releases = releasesOfTask(hub, taskId).filter(release => release.gateId === gate.id);
      views.push({
        planId: plan.id, gateId: gate.id, planState: plan.state, planRevision: rules.revision,
        ...(edited ? { authoredRevision: plan.revision, ...(authored === undefined ? { pendingRemoval: true } : { authoredParagraph: authored.unlockContext }) } : {}),
        destinationStageId: gate.stage.columnId,
        ...(destination === undefined ? {} : { destinationStageName: destination.name }),
        paragraph: gate.unlockContext, milestones, held,
        ...(coordination?.gateId === gate.id && coordination.reason === 'waiting-for-slot' ? { waitingForSlot: true } : {}),
        issues,
        releases,
      });
    }
  }
  return views;
}

/** One plan as the overview and the list tool read it, without expanding any paragraph. */
export function coordinationPlanView(hub: HubState, plan: CoordinationPlan): CoordinationPlanView {
  const rules = effectiveCoordinationRules(plan);
  const findings = shownFindings(plan, validateCoordinationPlan(hub, plan));
  let held = 0;
  const identities = new Set<string>();
  for (const gate of rules?.gates ?? []) {
    if (identities.has(gate.taskId + '\u0000' + gate.stage.stageIdentity)) continue;
    identities.add(gate.taskId + '\u0000' + gate.stage.stageIdentity);
    if (heldRequestAt(hub, gate)) held += 1;
  }
  const owner = hub.tasks.find(task => task.id === plan.ownerTaskId);
  const activation = plan.lastActive?.activation;
  const analysis = plan.state === 'active' && activation !== undefined
    ? wakeAnalysis(hub, plan, { maxParallel: activation.maxParallel, activationId: activation.id })
    : undefined;
  const woken = plan.state === 'active' && activation !== undefined ? plan.lastActive?.wakes?.length ?? 0 : 0;
  const waiting = analysis === undefined ? 0 : analysis.members.filter(member => member.reason === 'no-slot').length;
  const finished = Object.keys(plan.finished ?? {}).length;
  return {
    id: plan.id, ownerTaskId: plan.ownerTaskId, ...(owner === undefined ? {} : { ownerTitle: owner.title }),
    boardId: plan.boardId, projectId: plan.projectId, state: plan.state, revision: plan.revision,
    ...(plan.lastActive === undefined ? {} : { activeRevision: plan.lastActive.revision }),
    slots: coordinationPlanSlots(hub, plan),
    members: [...plan.members], held, issues: findings.length,
    findings: [...findings],
    ...(woken === 0 ? {} : { woken }),
    ...(waiting === 0 ? {} : { waiting }),
    ...(finished === 0 ? {} : { finished }),
  };
}

/** Whether one task currently retains a pending request waiting at one gate. */
export function heldRequestAt(hub: HubState, gate: CoordinationGate): boolean {
  const task = hub.tasks.find(value => value.id === gate.taskId);
  if (task === undefined) return false;
  if (task.heldEntry !== undefined) return task.heldEntry.hold.gateId === gate.id;
  if (task.pendingTransition?.coordination !== undefined) return task.pendingTransition.coordination.gateId === gate.id;
  if (task.scripted?.hold?.code === 'coordination-gate' && task.scripted.hold.coordination !== undefined) return task.scripted.hold.coordination.gateId === gate.id;
  if (task.deferredFirstStart?.status === 'held') return task.stageEntry?.stageIdentity === gate.stage.stageIdentity;
  return false;
}

/** One card-side declaration that its plan work is finished. */
export interface CoordinationFinishResult {
  readonly taskId: string;
  readonly planId: string;
  readonly finishedAt: string;
  readonly plans: ReadonlyArray<{ readonly planId: string; readonly finishedAt: string }>;
}

/** Record that one member finished its plan work; idempotent and stage-preserving. */
export function finishCoordinationWork(hub: HubState, taskId: string, deps: OperationDeps): { readonly result: CoordinationFinishResult; readonly changed: boolean } {
  const plans = (hub.coordination?.plans ?? []).filter(plan => plan.members.includes(taskId));
  invariant(plans.length > 0, 'NOT_A_PLAN_MEMBER', 'Card ' + taskId + ' is not a member of any coordination plan.');
  const at = deps.now();
  let changed = false;
  const entries: Array<{ planId: string; finishedAt: string }> = [];
  for (const plan of plans) {
    const existing = plan.finished?.[taskId];
    const finishedAt = existing ?? at;
    if (existing === undefined) {
      plan.finished = { ...(plan.finished ?? {}), [taskId]: at };
      plan.updatedAt = at;
      changed = true;
    }
    entries.push({ planId: plan.id, finishedAt });
  }
  if (changed) hub.updatedAt = at;
  const first = entries[0]!;
  return { result: { taskId, planId: first.planId, finishedAt: first.finishedAt, plans: entries }, changed };
}

/** The plan that one planning card owns, if any. */
export function planOwnedBy(hub: Pick<HubState, 'coordination'>, taskId: string): CoordinationPlan | undefined {
  return (hub.coordination?.plans ?? []).find(plan => plan.ownerTaskId === taskId);
}

/** The plan one destination card can be created into: editable, on that board, in that project. */
export function editablePlanForCreation(hub: HubState, planId: string): CoordinationPlan {
  const plan = requireCoordinationPlan(hub, planId);
  invariant(plan.state !== 'active', 'PLAN_ACTIVE', 'Creation into an active plan is not allowed; the plan is already delivering its reviewed revision.');
  return plan;
}

/** Whether any plan references this card, so a deletion preview can report the consequence. */
export function coordinationReferencesOfTask(hub: Pick<HubState, 'coordination' | 'tasks'>, taskId: string): { plans: number; heldRequests: number } {
  let plans = 0;
  let heldRequests = 0;
  for (const plan of hub.coordination?.plans ?? []) {
    const referenced = plan.ownerTaskId === taskId || plan.members.includes(taskId)
      || plan.gates.some(gate => gate.taskId === taskId || gate.prerequisites.some(prerequisite => prerequisite.taskId === taskId));
    if (referenced) plans += 1;
  }
  for (const task of hub.tasks ?? []) {
    const hold = task.pendingTransition?.coordination;
    if (hold === undefined) continue;
    const plan = (hub.coordination?.plans ?? []).find(value => value.id === hold.planId);
    if (plan?.gates.some(gate => gate.id === hold.gateId && gate.prerequisites.some(prerequisite => prerequisite.taskId === taskId))) heldRequests += 1;
  }
  return { plans, heldRequests };
}

/** The error a plan write raises for an unknown plan, kept in one place for tool results. */
export function planNotFound(planId: string): KanbanError {
  return new KanbanError('PLAN_NOT_FOUND', 'Coordination plan ' + planId + ' does not exist.');
}

/** The gates that a stop retains, for a read that reports what still governs holds. */
export function retainedGateCount(plan: CoordinationPlan): number {
  return effectiveCoordinationRules(plan)?.gates.length ?? 0;
}
