import { KanbanError, invariant } from '../shared/errors.js';
import type { Board, Column, HubState, HubTask } from '../shared/types.js';
import type {
  CoordinationEntryFact,
  CoordinationGate,
  CoordinationGateInput,
  CoordinationHold,
  CoordinationPlan,
  CoordinationPlanPatch,
  CoordinationPrerequisite,
  CoordinationRelease,
  CoordinationStageRef,
} from '../shared/coordination.js';
import { COORDINATION_LIMITS } from '../shared/coordination.js';
import type {
  CoordinationAutoStartAnalysis,
  CoordinationAutoStartCandidate,
  CoordinationAutoStartPlan,
  CoordinationAutoStartSkip,
  CoordinationDecision,
  CoordinationFinding,
  CoordinationGateView,
  CoordinationMilestoneView,
  CoordinationPlanView,
  CoordinationValidation,
} from './coordination-types.js';
import type { OperationDeps } from './hub-operations.js';
import { ensureLocalStageIdentity } from './stage-identity.js';
import { hasUnresolvedEntry } from './stage-entry.js';
import { ownedStageTargets } from './coordination-route.js';
import { hasOnwardRoute, ownsStageRouting, transitionAccess } from './transitions.js';

export type { CoordinationAutoStartAnalysis, CoordinationAutoStartCandidate, CoordinationAutoStartPlan, CoordinationAutoStartSkip, CoordinationDecision, CoordinationFinding, CoordinationGateView, CoordinationMilestoneView, CoordinationPlanView, CoordinationValidation } from './coordination-types.js';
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
  if ((hub.coordination?.entries ?? []).some(fact => fact.taskId === taskId && fact.stageIdentity === stageIdentity)) return true;
  const task = hub.tasks.find(value => value.id === taskId);
  if (task === undefined) return false;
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

/** Seed the provable current placement of every task that already recorded a stage entry. */
export function seedCoordinationEntries(hub: HubState): void {
  for (const board of hub.boards) {
    for (const task of hub.tasks.filter(value => value.boardId === board.id)) {
      if (task.stageEntry === undefined) continue;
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

/** Normalize the optional plan limit; a supplied value must be an integer in the authored range. */
export function normalizeMaxInProgress(value: unknown): number {
  invariant(typeof value === 'number' && Number.isSafeInteger(value)
    && value >= COORDINATION_LIMITS.minInProgress && value <= COORDINATION_LIMITS.maxInProgress,
    'INVALID_INPUT', 'Plan max in progress must be an integer from ' + COORDINATION_LIMITS.minInProgress + ' to ' + COORDINATION_LIMITS.maxInProgress + '.');
  return value;
}

/** One gate as a caller authors it; an existing gate id may change only its paragraph and automatic-start opt-in. */
function normalizeGate(hub: HubState, input: CoordinationGateInput, deps: OperationDeps, existing?: CoordinationGate): CoordinationGate {
  const taskId = requiredText(input?.taskId, 'Gate card', 200);
  const cardBoard = boardOfTask(hub, taskId);
  invariant(cardBoard !== undefined, 'TASK_NOT_FOUND', 'Gate card ' + taskId + ' does not exist in this Hub.');
  const stage = stageRef(cardBoard, requiredText(input.columnId, 'Gate destination stage', 200), deps);
  const unlockContext = requiredText(input.unlockContext, 'Gate paragraph', COORDINATION_LIMITS.paragraphLength);
  const prerequisites = normalizePrerequisites(hub, input, deps);
  if (existing !== undefined) {
    invariant(existing.taskId === taskId && existing.stage.stageIdentity === stage.stageIdentity,
      'INVALID_INPUT', 'A gate keeps its card and destination stage. Remove it and author a new gate to retarget it.');
    invariant(sameMilestones(existing.prerequisites, prerequisites),
      'INVALID_INPUT', 'A gate keeps its milestones. Remove it and author a new gate to change them.');
    const autoStart = input.autoStart === undefined ? existing.autoStart : input.autoStart === true;
    return { ...existing, unlockContext, ...(autoStart === undefined ? {} : { autoStart }) };
  }
  const autoStart = input.autoStart === undefined ? undefined : input.autoStart === true;
  return { id: deps.id(), taskId, stage, prerequisites, unlockContext, ...(autoStart === undefined ? {} : { autoStart }) };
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
  readonly maxInProgress?: number;
  readonly members?: readonly string[];
  readonly gates?: readonly CoordinationGateInput[];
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
  // Each gate and milestone resolves its stage on the board of the card it names.
  const gates = (input.gates ?? []).map(gate => normalizeGate(hub, gate, deps));
  invariant(gates.length <= COORDINATION_LIMITS.gatesPerPlan, 'PLAN_LIMIT', 'A plan can hold at most ' + COORDINATION_LIMITS.gatesPerPlan + ' gates.');
  invariant(uniqueGateTargets(gates), 'PLAN_CONFLICT', 'Two gates in this plan target the same card and destination stage.');
  const requested = (input.members ?? []).map(value => requiredText(value, 'Plan member task', 200));
  invariant(requested.length + gates.length <= COORDINATION_LIMITS.membersPerPlan, 'PLAN_LIMIT', 'A plan can hold at most ' + COORDINATION_LIMITS.membersPerPlan + ' members.');
  const members = [...new Set([...requested, ...gates.map(gate => gate.taskId)])];
  invariant(members.length <= COORDINATION_LIMITS.membersPerPlan, 'PLAN_LIMIT', 'A plan can hold at most ' + COORDINATION_LIMITS.membersPerPlan + ' members.');
  const maxInProgress = input.maxInProgress === undefined ? undefined : normalizeMaxInProgress(input.maxInProgress);
  const at = deps.now();
  const plan: CoordinationPlan = {
    id: input.id ?? deps.id(), ownerTaskId, boardId: board.id, projectId: owner.projectId,
    state: 'draft', revision: 1, ...(maxInProgress === undefined ? {} : { maxInProgress }), members, gates, createdAt: at, updatedAt: at,
  };
  const findings = structuralFindings(hub, plan);
  invariant(findings.length === 0, 'INVALID_PLAN', findings[0]?.message ?? 'The coordination plan is invalid.');
  state.plans.push(plan);
  hub.updatedAt = at;
  return plan;
}

/**
 * Apply one partial patch atomically. An active plan refuses edits; a draft or a
 * stopped plan accepts them as one new authored revision or not at all.
 */
export function patchCoordinationPlan(hub: HubState, planId: string, patch: CoordinationPlanPatch, deps: OperationDeps): CoordinationPlan {
  const plan = requireCoordinationPlan(hub, planId);
  invariant(plan.state !== 'active', 'PLAN_ACTIVE', 'Stop the plan before editing its rules.');
  invariant(Number.isSafeInteger(patch.expectedRevision) && patch.expectedRevision === plan.revision,
    'REVISION_CONFLICT', 'The plan changed since the reviewed revision; read it again before patching.');
  const board = boardOfPlan(hub, plan);
  requireCard(hub, plan.ownerTaskId);
  const adds = (patch.addMembers ?? []).map(value => requiredText(value, 'Plan member task', 200));
  const removes = (patch.removeMembers ?? []).map(value => requiredText(value, 'Plan member task', 200));
  const removeGates = [...new Set(patch.removeGates ?? [])];
  const upserts = patch.upsertGates ?? [];
  const maxInProgress = patch.maxInProgress === undefined ? undefined : normalizeMaxInProgress(patch.maxInProgress);
  invariant(adds.length + removes.length + removeGates.length + upserts.length + (maxInProgress === undefined ? 0 : 1) > 0, 'INVALID_INPUT', 'A patch must change at least one member, gate, or limit.');
  for (const id of removeGates) invariant(plan.gates.some(gate => gate.id === id), 'GATE_NOT_FOUND', 'The gate to remove does not exist.');
  const gates = plan.gates.filter(gate => !removeGates.includes(gate.id)).map(gate => ({ ...gate }));
  for (const input of upserts) {
    if (input.id === undefined) { gates.push(normalizeGate(hub, input, deps)); continue; }
    const existing = gates.find(gate => gate.id === input.id);
    invariant(existing, 'GATE_NOT_FOUND', 'The gate to edit does not exist.');
    gates[gates.indexOf(existing!)] = normalizeGate(hub, input, deps, existing);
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
  const next: CoordinationPlan = { ...plan, ...(maxInProgress === undefined ? {} : { maxInProgress }), members, gates: survivingGates, revision: plan.revision + 1, updatedAt: deps.now() };
  const findings = structuralFindings(hub, next);
  invariant(findings.length === 0, 'INVALID_PLAN', findings[0]?.message ?? 'The coordination plan is invalid.');
  hub.coordination!.plans[hub.coordination!.plans.indexOf(plan)] = next;
  hub.updatedAt = next.updatedAt;
  return next;
}

/** Activate the reviewed revision. Repeating Start on the already-active revision is a no-op. */
export function startCoordinationPlan(hub: HubState, planId: string, expectedRevision: number, deps: OperationDeps): CoordinationPlan {
  // expectedRevision is a review guard against activating a different revision; it is
  // not proof of consent. The planner-only surface and the person's explicit request
  // remain the authorization boundary, and this call never widens either.
  const plan = requireCoordinationPlan(hub, planId);
  invariant(Number.isSafeInteger(expectedRevision), 'REVISION_CONFLICT', 'Start requires the reviewed plan revision.');
  if (plan.state === 'active' && plan.revision === expectedRevision) return plan;
  invariant(expectedRevision === plan.revision, 'REVISION_CONFLICT', 'The plan changed since the reviewed revision; read it again before starting it.');
  requireCard(hub, plan.ownerTaskId);
  const validation = validateCoordinationPlan(hub, plan);
  invariant(validation.ok, 'PLAN_INVALID', validation.ok ? '' : 'The plan cannot start: ' + validation.findings.map(finding => finding.message).join(' '));
  const at = deps.now();
  plan.state = 'active';
  plan.lastActive = freezePlan(plan, at);
  plan.updatedAt = at;
  hub.updatedAt = at;
  return plan;
}

/** The immutable copy of one revision a Stop keeps enforcing. */
export function freezePlan(plan: CoordinationPlan, activatedAt: string): NonNullable<CoordinationPlan['lastActive']> {
  return {
    revision: plan.revision,
    activatedAt,
    ...(plan.maxInProgress === undefined ? {} : { maxInProgress: plan.maxInProgress }),
    members: [...plan.members],
    gates: plan.gates.map(gate => ({ ...gate, stage: { ...gate.stage }, prerequisites: gate.prerequisites.map(value => ({ ...value, stage: { ...value.stage } })) })),
  };
}

/** The effective automatic-start limit: the frozen activated value, or the authored value, or the default. */
export function effectiveMaxInProgress(plan: CoordinationPlan): number {
  if (plan.lastActive?.maxInProgress !== undefined) return plan.lastActive.maxInProgress;
  if (plan.state === 'active' && plan.maxInProgress !== undefined) return plan.maxInProgress;
  if (plan.state === 'draft' && plan.maxInProgress !== undefined) return plan.maxInProgress;
  return COORDINATION_LIMITS.defaultMaxInProgress;
}

/** Stop releasing entries while the last active rules keep governing existing holds. */
export function stopCoordinationPlan(hub: HubState, planId: string, deps: OperationDeps): CoordinationPlan {
  const plan = requireCoordinationPlan(hub, planId);
  invariant(plan.state === 'active', 'PLAN_NOT_ACTIVE', 'Only an active plan can stop.');
  const at = deps.now();
  plan.state = 'stopped';
  plan.updatedAt = at;
  hub.updatedAt = at;
  return plan;
}

/** The gates and revision a stopped or active plan still enforces. */
export function effectiveCoordinationRules(plan: CoordinationPlan): { revision: number; gates: readonly CoordinationGate[]; maxInProgress: number } | undefined {
  if (plan.state === 'active') return { revision: plan.revision, gates: plan.gates, maxInProgress: effectiveMaxInProgress(plan) };
  if (plan.state === 'stopped' && plan.lastActive !== undefined) return { revision: plan.lastActive.revision, gates: plan.lastActive.gates, maxInProgress: plan.lastActive.maxInProgress ?? COORDINATION_LIMITS.defaultMaxInProgress };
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
export function validateCoordinationPlan(hub: HubState, plan: CoordinationPlan): CoordinationValidation {
  const structural = structuralFindings(hub, plan);
  const activation: CoordinationFinding[] = [];
  if (plan.maxInProgress !== undefined
    && (!Number.isSafeInteger(plan.maxInProgress)
      || plan.maxInProgress < COORDINATION_LIMITS.minInProgress
      || plan.maxInProgress > COORDINATION_LIMITS.maxInProgress)) {
    activation.push({
      code: 'invalid-limit',
      message: 'Plan max in progress must be an integer from ' + COORDINATION_LIMITS.minInProgress + ' to ' + COORDINATION_LIMITS.maxInProgress + '.',
    });
  }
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
    if (gate.autoStart !== true) continue;
    const card = hub.tasks.find(value => value.id === gate.taskId);
    const board = boardOfTask(hub, gate.taskId);
    if (card === undefined || board === undefined) continue;
    const destination = resolveCoordinationStage(board, gate.stage);
    if (destination === undefined) continue;
    const occupiable = occupiableColumns(board, card.columnId);
    if (![...occupiable].some(columnId => ownsStageTarget(board, columnId, destination.id))) {
      activation.push({
        code: 'unreachable-auto-start',
        message: 'Gate ' + gate.id + ' cannot start automatically: no configured route reaches ' + destination.name + ' from any stage ' + (card.title || card.id) + ' can occupy.',
        gateId: gate.id,
      });
    }
  }
  const findings = [...structural, ...activation];
  return findings.length === 0 ? { ok: true } : { ok: false, findings };
}

/** Every stage id a card can occupy from one stage through the workflow's configured routes. */
function occupiableColumns(board: Board, fromColumnId: string): Set<string> {
  const seen = new Set<string>();
  if (!board.workflow.columns.some(column => column.id === fromColumnId)) return seen;
  const queue = [fromColumnId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const next of ownedStageTargets(board.workflow, current)) if (!seen.has(next)) queue.push(next);
  }
  return seen;
}

/** Whether one stage configures a direct route into the destination. */
function ownsStageTarget(board: Board, fromColumnId: string, destinationId: string): boolean {
  if (fromColumnId === destinationId) return true;
  return ownedStageTargets(board.workflow, fromColumnId).includes(destinationId);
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

/** How many members of one plan are in progress right now. */
export function coordinationInProgress(hub: Pick<HubState, 'tasks' | 'boards'>, plan: CoordinationPlan): number {
  let count = 0;
  for (const memberId of plan.members) {
    const task = hub.tasks.find(value => value.id === memberId);
    const board = task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
    if (task === undefined || board === undefined) continue;
    if (memberInProgress(board, task)) count += 1;
  }
  return count;
}

/** The plan's slots in use out of its effective limit. */
export function coordinationPlanSlots(hub: Pick<HubState, 'tasks' | 'boards'>, plan: CoordinationPlan): { used: number; limit: number } {
  return { used: coordinationInProgress(hub, plan), limit: effectiveMaxInProgress(plan) };
}

/** The persisted reasons one member cannot be started right now. */
function memberBusy(hub: HubState, task: HubTask, nativeBusy: ((taskId: string) => boolean) | undefined): boolean {
  if (task.operation !== null && task.operation !== undefined) return true;
  if (task.pendingTransition !== undefined) return true;
  if (hasUnresolvedEntry(task)) return true;
  if (task.autoMode?.hold !== undefined || task.autoMode?.pause !== undefined) return true;
  const project = hub.projects.find(value => value.id === task.projectId);
  if (project?.operation !== undefined) return true;
  return nativeBusy?.(task.id) === true;
}

/**
 * Compute the automatic starts one Hub's active plans may admit now. Pure: it reads
 * only the Hub state and an optional native busy predicate, so table tests can drive
 * every eligibility rule without a host. Gates are ordered FIFO by the moment their
 * last milestone was proven (or the plan's activation for an empty gate), then by
 * member order in the plan; the per-plan in-progress count is evaluated against all
 * members before any candidate is accepted.
 */
export function autoStartCandidates(hub: HubState, nativeBusy?: (taskId: string) => boolean): CoordinationAutoStartAnalysis {
  const plans: CoordinationAutoStartPlan[] = [];
  const allCandidates: CoordinationAutoStartCandidate[] = [];
  const allSkipped: CoordinationAutoStartSkip[] = [];
  const slots: Record<string, { used: number; limit: number }> = {};
  for (const plan of hub.coordination?.plans ?? []) {
    if (plan.state !== 'active') continue;
    const rules = effectiveCoordinationRules(plan);
    if (rules === undefined) continue;
    const limit = rules.maxInProgress ?? COORDINATION_LIMITS.defaultMaxInProgress;
    const inProgress = coordinationInProgress(hub, plan);
    const activationAt = plan.lastActive?.activatedAt ?? plan.updatedAt;
    interface Eligible {
      readonly sorted: string;
      readonly memberOrder: number;
      readonly gateOrder: number;
      readonly candidate: CoordinationAutoStartCandidate;
      readonly skipTemplate: Omit<CoordinationAutoStartSkip, 'reason'>;
    }
    const eligible: Eligible[] = [];
    const skipped: Array<CoordinationAutoStartSkip & { readonly gateOrder: number }> = [];
    for (const [gateOrder, gate] of rules.gates.entries()) {
      if (gate.autoStart !== true) continue;
      const memberOrder = plan.members.indexOf(gate.taskId);
      const memberIndex = memberOrder < 0 ? plan.members.length : memberOrder;
      const task = hub.tasks.find(value => value.id === gate.taskId);
      const board = task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
      const destination = board === undefined ? undefined : resolveCoordinationStage(board, gate.stage);
      const destinationStageId = destination?.id ?? gate.stage.columnId;
      const base = {
        planId: plan.id,
        planRevision: rules.revision,
        gateId: gate.id,
        taskId: gate.taskId,
        destinationStageId,
        destinationStageIdentity: gate.stage.stageIdentity,
      };
      const findings = gateFindings(hub, gate);
      if (findings.length > 0 || task === undefined || board === undefined || destination === undefined) {
        skipped.push({ ...base, reason: 'invalid', provenAt: activationAt, memberOrder: memberIndex, gateOrder });
        continue;
      }
      // A gate that already committed a release for this member started once and never
      // starts again, even after Stop/Start rewrites the activation or a milestone card
      // re-enters its stage. A removed and re-authored gate has a new identity and may start.
      const alreadyReleased = (hub.coordination?.releases ?? []).some(release => release.gateId === gate.id && release.taskId === gate.taskId);
      if (alreadyReleased) continue;
      // Only a gate whose every milestone is proven is ready to consider.
      if (!gate.prerequisites.every(prerequisite => reachedCoordinationStage(hub, prerequisite.taskId, prerequisite.stage.stageIdentity))) continue;
      const provenAt = gate.prerequisites.length === 0
        ? activationAt
        : gate.prerequisites.reduce((latest, prerequisite) => {
          const at = milestoneProvenAt(hub, prerequisite.taskId, prerequisite.stage.stageIdentity);
          return at > latest ? at : latest;
        }, '');
      const baseline = gate.prerequisites.length === 0 ? activationAt : provenAt;
      // Already in or admitted to the destination: the gate has nothing left to start.
      if (task.columnId === destination.id) continue;
      const admitted = (hub.coordination?.entries ?? []).some(fact => fact.taskId === task.id
        && fact.stageIdentity === gate.stage.stageIdentity && fact.at > baseline);
      if (admitted) continue;
      if (memberBusy(hub, task, nativeBusy)) {
        skipped.push({ ...base, reason: 'busy', provenAt, memberOrder: memberIndex, gateOrder });
        continue;
      }
      const source = board.workflow.columns.find(column => column.id === task.columnId);
      const routeAllowed = source !== undefined && !ownsStageRouting(source)
        && transitionAccess(board.workflow, task.columnId, destination.id) === 'allowed';
      if (!routeAllowed) {
        skipped.push({ ...base, reason: 'not-startable', provenAt, memberOrder: memberIndex, gateOrder });
        continue;
      }
      const candidate: CoordinationAutoStartCandidate = {
        ...base,
        paragraph: gate.unlockContext,
        provenAt,
        memberOrder: memberIndex,
      };
      eligible.push({
        sorted: provenAt,
        memberOrder: memberIndex,
        gateOrder,
        candidate,
        skipTemplate: { ...base, provenAt, memberOrder: memberIndex },
      });
    }
    eligible.sort((left, right) => {
      if (left.sorted !== right.sorted) return left.sorted < right.sorted ? -1 : 1;
      if (left.memberOrder !== right.memberOrder) return left.memberOrder - right.memberOrder;
      return left.gateOrder - right.gateOrder;
    });
    const free = Math.max(0, limit - inProgress);
    const candidates: CoordinationAutoStartCandidate[] = [];
    const reservedMembers = new Set<string>();
    for (const entry of eligible) {
      if (candidates.length >= free) {
        skipped.push({ ...entry.skipTemplate, reason: 'no-slot', gateOrder: entry.gateOrder });
        continue;
      }
      if (reservedMembers.has(entry.candidate.taskId)) {
        skipped.push({ ...entry.skipTemplate, reason: 'busy', gateOrder: entry.gateOrder });
        continue;
      }
      reservedMembers.add(entry.candidate.taskId);
      candidates.push(entry.candidate);
    }
    skipped.sort((left, right) => {
      if (left.provenAt !== right.provenAt) return left.provenAt < right.provenAt ? -1 : 1;
      if (left.memberOrder !== right.memberOrder) return left.memberOrder - right.memberOrder;
      return left.gateOrder - right.gateOrder;
    });
    const publicSkipped: CoordinationAutoStartSkip[] = skipped.map(entry => {
      const { gateOrder: _gateOrder, ...skip } = entry;
      return skip;
    });
    const planSlots = { used: inProgress, limit };
    plans.push({
      planId: plan.id,
      planRevision: rules.revision,
      inProgress,
      limit,
      slots: planSlots,
      candidates,
      skipped: publicSkipped,
    });
    slots[plan.id] = planSlots;
    allCandidates.push(...candidates);
    allSkipped.push(...publicSkipped);
  }
  return { plans, candidates: allCandidates, skipped: allSkipped, slots };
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
 * The decision one authorized entry faces before placement: no gate, a retained
 * request, or a release carrying the frozen paragraph of the governing revision.
 */
export function evaluateCoordinationEntry(hub: HubState, board: Board, taskId: string, columnId: string): CoordinationDecision {
  const governing = governingCoordinationGate(hub, board, taskId, columnId);
  if (governing === undefined) return { kind: 'none' };
  const { plan, gate, revision } = governing;
  const issues = gateFindings(hub, gate);
  const missing: Array<{ prerequisiteId: string; taskId: string; stageIdentity: string }> = [];
  for (const prerequisite of gate.prerequisites) {
    if (reachedCoordinationStage(hub, prerequisite.taskId, prerequisite.stage.stageIdentity)) continue;
    missing.push({ prerequisiteId: prerequisite.id, taskId: prerequisite.taskId, stageIdentity: prerequisite.stage.stageIdentity });
  }
  if (plan.state !== 'active' || issues.length > 0 || missing.length > 0) {
    const hold: CoordinationHold = {
      planId: plan.id, gateId: gate.id, planRevision: revision,
      planState: plan.state === 'active' ? 'active' : 'stopped', missing, at: new Date().toISOString(),
    };
    return { kind: 'hold', hold, gate, planId: plan.id, planRevision: revision, issues };
  }
  return { kind: 'release', planId: plan.id, gateId: gate.id, planRevision: revision, paragraph: gate.unlockContext, gate };
}
/** Whether two holds state the same facts, ignoring the moment they were evaluated. */
export function sameCoordinationHold(current: CoordinationHold | undefined, next: CoordinationHold): boolean {
  if (current === undefined) return false;
  return current.planId === next.planId && current.gateId === next.gateId
    && current.planRevision === next.planRevision && current.planState === next.planState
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
  const analysis = autoStartCandidates(hub);
  const autoStartByGate = new Map<string, { state?: 'ready-waiting' | 'auto-started'; reason?: 'not-startable' | 'busy' | 'no-slot' | 'invalid' }>();
  for (const planResult of analysis.plans) {
    for (const candidate of planResult.candidates) autoStartByGate.set(planResult.planId + '\u0000' + candidate.gateId, { state: 'ready-waiting' });
    for (const skipped of planResult.skipped) autoStartByGate.set(planResult.planId + '\u0000' + skipped.gateId, { state: 'ready-waiting', reason: skipped.reason });
  }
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
      const held = card?.pendingTransition?.coordination?.gateId === gate.id
        || (card?.scripted?.hold?.code === 'coordination-gate' && card.scripted.hold.coordination?.gateId === gate.id)
        || (card?.deferredFirstStart?.status === 'held' && card.stageEntry?.stageIdentity === gate.stage.stageIdentity);
      const edited = plan.state === 'stopped' && plan.lastActive !== undefined && plan.revision !== plan.lastActive.revision;
      const authored = edited ? plan.gates.find(value => value.id === gate.id) : undefined;
      const releases = releasesOfTask(hub, taskId).filter(release => release.gateId === gate.id);
      const autoStartInfo = autoStartByGate.get(plan.id + '\u0000' + gate.id);
      const autoStarted = releases.some(release => release.origin === 'auto-start');
      views.push({
        planId: plan.id, gateId: gate.id, planState: plan.state, planRevision: rules.revision,
        ...(edited ? { authoredRevision: plan.revision, ...(authored === undefined ? { pendingRemoval: true } : { authoredParagraph: authored.unlockContext }) } : {}),
        destinationStageId: gate.stage.columnId,
        ...(destination === undefined ? {} : { destinationStageName: destination.name }),
        paragraph: gate.unlockContext, milestones, held, issues,
        ...(gate.autoStart === true ? { autoStart: true } : {}),
        ...(autoStarted ? { autoStartState: 'auto-started' as const } : autoStartInfo?.state === undefined ? {} : { autoStartState: autoStartInfo.state }),
        ...(autoStartInfo?.reason === undefined ? {} : { autoStartReason: autoStartInfo.reason }),
        releases,
      });
    }
  }
  return views;
}

/** One plan as the overview and the list tool read it, without expanding any paragraph. */
export function coordinationPlanView(hub: HubState, plan: CoordinationPlan): CoordinationPlanView {
  const rules = effectiveCoordinationRules(plan);
  const findings = validateCoordinationPlan(hub, plan);
  let held = 0;
  const identities = new Set<string>();
  for (const gate of rules?.gates ?? []) {
    if (identities.has(gate.taskId + '\u0000' + gate.stage.stageIdentity)) continue;
    identities.add(gate.taskId + '\u0000' + gate.stage.stageIdentity);
    if (heldRequestAt(hub, gate)) held += 1;
  }
  const owner = hub.tasks.find(task => task.id === plan.ownerTaskId);
  return {
    id: plan.id, ownerTaskId: plan.ownerTaskId, ...(owner === undefined ? {} : { ownerTitle: owner.title }),
    boardId: plan.boardId, projectId: plan.projectId, state: plan.state, revision: plan.revision,
    ...(plan.lastActive === undefined ? {} : { activeRevision: plan.lastActive.revision }),
    slots: coordinationPlanSlots(hub, plan),
    members: [...plan.members], held, issues: findings.ok ? 0 : findings.findings.length,
    findings: findings.ok ? [] : findings.findings,
  };
}

/** Whether one task currently retains a pending request waiting at one gate. */
export function heldRequestAt(hub: HubState, gate: CoordinationGate): boolean {
  const task = hub.tasks.find(value => value.id === gate.taskId);
  if (task === undefined) return false;
  if (task.pendingTransition?.coordination !== undefined) return task.pendingTransition.coordination.gateId === gate.id;
  if (task.scripted?.hold?.code === 'coordination-gate' && task.scripted.hold.coordination !== undefined) return task.scripted.hold.coordination.gateId === gate.id;
  if (task.deferredFirstStart?.status === 'held') return task.stageEntry?.stageIdentity === gate.stage.stageIdentity;
  return false;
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
