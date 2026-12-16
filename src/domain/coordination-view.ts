import type { Board, HubState } from '../shared/types.js';
import type {
  CoordinationBoardGateView,
  CoordinationBoardHeldView,
  CoordinationBoardMemberView,
  CoordinationBoardMilestoneView,
  CoordinationBoardPlanView,
  CoordinationBoardView,
  CoordinationGate,
  CoordinationPlan,
  CoordinationPlanDetailView,
  CoordinationTaskDetailView,
  CoordinationTaskGateDetail,
} from '../shared/coordination.js';
import { ownedStageTargets } from './coordination-route.js';
import {
  achievableEntryFacts,
  currentStageIdentity,
  coordinationPlanSlots,
  coordinationReservedSet,
  effectiveCoordinationRules,
  gateFindings,
  reachedCoordinationStage,
  releasesOfTask,
  resolveCoordinationStage,
  structuralFindings,
  validateCoordinationPlan,
  wakeAnalysis,
} from './coordination-plan.js';

/** The gates a plan displays: its authored rules for a draft, its effective rules otherwise. */
function displayedGates(plan: CoordinationPlan): readonly CoordinationGate[] {
  return plan.state === 'draft' ? plan.gates : effectiveCoordinationRules(plan)?.gates ?? [];
}

/** The board a referenced card actually lives on: every stage resolves there. */
function cardBoard(hub: HubState, taskId: string): Board | undefined {
  const task = hub.tasks.find(value => value.id === taskId);
  return task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
}

/** One request the host actually retains, with the plan and gate that explain it. */
interface ActualHold {
  readonly kind: 'entry' | 'scripted' | 'first-start';
  readonly planId: string;
  readonly gateId?: string;
  readonly stageColumnId: string;
  readonly waitingForSlot?: boolean;
}

function actualHolds(hub: Pick<HubState, 'coordination' | 'tasks'>, plan: CoordinationPlan): Map<string, ActualHold> {
  const holds = new Map<string, ActualHold>();
  const gateFor = (taskId: string, stageIdentity: string | undefined): string | undefined => {
    if (stageIdentity === undefined) return undefined;
    for (const gate of effectiveCoordinationRules(plan)?.gates ?? []) {
      if (gate.taskId === taskId && gate.stage.stageIdentity === stageIdentity) return gate.id;
    }
    return undefined;
  };
  for (const task of hub.tasks) {
    if (!plan.members.includes(task.id)) continue;
    const pending = task.pendingTransition?.coordination;
    if (pending !== undefined && pending.planId === plan.id) {
      holds.set(task.id, {
        kind: 'entry', planId: pending.planId, gateId: pending.gateId,
        stageColumnId: task.pendingTransition!.columnId,
        ...(pending.reason === 'waiting-for-slot' ? { waitingForSlot: true } : {}),
      });
    }
    // A held entry: the card already sits in its destination and the plan holds what it is owed there.
    const heldEntry = task.heldEntry;
    if (heldEntry !== undefined && heldEntry.hold.planId === plan.id) {
      holds.set(task.id, {
        kind: 'entry', planId: heldEntry.hold.planId, gateId: heldEntry.hold.gateId,
        stageColumnId: heldEntry.columnId,
        ...(heldEntry.hold.reason === 'waiting-for-slot' ? { waitingForSlot: true } : {}),
      });
    }
    const scripted = task.scripted?.hold;
    if (scripted?.code === 'coordination-gate' && scripted.coordination?.planId === plan.id) {
      holds.set(task.id, { kind: 'scripted', planId: scripted.coordination.planId, gateId: scripted.coordination.gateId, stageColumnId: task.columnId });
    }
    const deferred = task.deferredFirstStart;
    if (deferred?.status === 'held' && deferred.planId === plan.id) {
      const gateId = gateFor(task.id, task.stageEntry?.stageIdentity);
      holds.set(task.id, { kind: 'first-start', planId: deferred.planId, ...(gateId === undefined ? {} : { gateId }), stageColumnId: deferred.columnId });
    }
  }
  return holds;
}

function milestoneViews(hub: HubState, gate: CoordinationGate, achievable: ReadonlySet<string>): CoordinationBoardMilestoneView[] {
  return gate.prerequisites.map(prerequisite => {
    const task = hub.tasks.find(value => value.id === prerequisite.taskId);
    const board = cardBoard(hub, prerequisite.taskId);
    const stage = board === undefined ? undefined : resolveCoordinationStage(board, prerequisite.stage);
    const reached = reachedCoordinationStage(hub, prerequisite.taskId, prerequisite.stage.stageIdentity);
    // Every fact resolves on the milestone card's own board, never on the board the
    // planner happens to be reading, so a homonymous stage id names the right stage.
    return {
      taskId: prerequisite.taskId,
      ...(task === undefined ? {} : { title: task.title }),
      ...(board === undefined ? {} : { boardId: board.id, boardName: board.name }),
      ...(task === undefined ? {} : { projectId: task.projectId }),
      ...(stage === undefined ? {} : { stageId: stage.id, stageName: stage.name }),
      reached,
      reachable: reached || achievable.has(prerequisite.taskId + '\u0000' + prerequisite.stage.stageIdentity),
      invalid: task === undefined || stage === undefined,
    };
  });
}

/** The authored paragraph of a stopped plan's pending revision, when it differs. */
function authoredGateFacts(plan: CoordinationPlan, gate: CoordinationGate): { authoredRevision?: number; authoredParagraph?: string; pendingRemoval?: boolean } {
  if (plan.state !== 'stopped') return {};
  const rules = effectiveCoordinationRules(plan);
  if (rules === undefined || rules.revision === plan.revision) return {};
  const authored = plan.gates.find(value => value.id === gate.id);
  return {
    authoredRevision: plan.revision,
    ...(authored === undefined ? { pendingRemoval: true } : { authoredParagraph: authored.unlockContext }),
  };
}

function gateView(hub: HubState, plan: CoordinationPlan, gate: CoordinationGate, achievable: ReadonlySet<string>, holds: ReadonlyMap<string, ActualHold>): CoordinationBoardGateView {
  const board = cardBoard(hub, gate.taskId);
  const destination = board === undefined ? undefined : resolveCoordinationStage(board, gate.stage);
  const task = hub.tasks.find(value => value.id === gate.taskId);
  const releases = releasesOfTask(hub, gate.taskId).filter(release => release.gateId === gate.id).map(releaseView);
  const hold = holds.get(gate.taskId);
  const held = hold?.gateId === gate.id;
  return {
    planId: plan.id,
    gateId: gate.id,
    planState: plan.state,
    planRevision: effectiveCoordinationRules(plan)?.revision ?? plan.revision,
    ...authoredGateFacts(plan, gate),
    ...(board === undefined ? {} : { boardId: board.id, boardName: board.name }),
    ...(task === undefined ? {} : { projectId: task.projectId }),
    destinationStageId: gate.stage.columnId,
    ...(destination === undefined ? {} : { destinationStageName: destination.name }),
    held,
    ...(held ? { holdReason: holdReason(hub, gate, plan, achievable, hold?.waitingForSlot === true) } : {}),
    ...(held && hold?.waitingForSlot === true ? { waitingForSlot: true } : {}),
    ...(gate.updatedAt === undefined ? {} : { updatedAt: gate.updatedAt }),
    milestones: milestoneViews(hub, gate, achievable),
    issues: gateFindings(hub, gate).map(finding => finding.message),
    paragraph: gate.unlockContext,
    releases,
  };
}

function releaseView(release: { id: string; planRevision: number; paragraph: string; paragraphDelivered?: 'wake' | 'entry' | 'earlier'; outcome: string; at: string; deliveredAt?: string; sessionId?: string }) {
  return {
    id: release.id, planRevision: release.planRevision, paragraph: release.paragraph,
    ...(release.paragraphDelivered === undefined ? {} : { paragraphDelivered: release.paragraphDelivered }),
    outcome: release.outcome as 'pending' | 'confirmed' | 'unconfirmed' | 'no-turn', at: release.at,
    ...(release.deliveredAt === undefined ? {} : { deliveredAt: release.deliveredAt }),
    ...(release.sessionId === undefined ? {} : { sessionId: release.sessionId }),
  };
}

/** Why one actually retained request waits, written for a person. */
function holdReason(hub: HubState, gate: CoordinationGate, plan: CoordinationPlan, achievable: ReadonlySet<string>, waitingForSlot = false): string {
  if (waitingForSlot) return 'Waiting for a free slot.';
  const missing = milestoneViews(hub, gate, achievable).filter(milestone => !milestone.reached);
  const issues = gateFindings(hub, gate).map(finding => finding.message);
  if (issues.length > 0) return issues[0]!;
  if (missing.length > 0) {
    // Name the required stage entry, resolved on the milestone card's own board, so the
    // reason never reduces the milestone to its card title or to the retained destination.
    const names = missing.map(milestone => (milestone.title ?? milestone.taskId) + (milestone.stageName === undefined ? '' : ' to enter ' + milestone.stageName));
    // Start alone cannot repair a missing milestone; say both, so a stopped plan never
    // reads as though Start were sufficient.
    return plan.state === 'stopped'
      ? 'Waiting for the plan to start; still needs ' + names.join(', ') + '.'
      : 'Waiting for ' + names.join(', ') + '.';
  }
  if (plan.state === 'stopped') return 'Waiting for the plan to start.';
  return 'Waiting for its entry gate.';
}

/** One member status summary from the current activation and the slot queue. */
interface MemberStatus {
  readonly woken: boolean;
  readonly wokenAt?: string;
  readonly waitingForSlot: boolean;
  readonly finished: boolean;
  readonly finishedAt?: string;
}

function memberStatuses(hub: Pick<HubState, 'tasks' | 'boards' | 'coordination'>, plan: CoordinationPlan): Map<string, MemberStatus> {
  const statuses = new Map<string, MemberStatus>();
  const activation = plan.state === 'active' ? plan.lastActive?.activation : undefined;
  const wakes = activation === undefined ? [] : plan.lastActive?.wakes ?? [];
  const wakeByTask = new Map(wakes.map(wake => [wake.taskId, wake]));
  const analysis = activation === undefined
    ? undefined
    : wakeAnalysis(hub as HubState, plan, { maxParallel: activation.maxParallel, activationId: activation.id, fresh: false });
  const noSlot = new Set<string>();
  for (const member of analysis?.members ?? []) {
    if (member.reason === 'no-slot') noSlot.add(member.taskId);
    if (member.alreadyWoken) noSlot.delete(member.taskId);
  }
  for (const memberId of plan.members) {
    const task = hub.tasks.find(value => value.id === memberId);
    const board = task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
    const finishedAt = plan.finished?.[memberId];
    const wake = wakeByTask.get(memberId);
    const stillInWakeStage = wake !== undefined && task !== undefined && task.columnId === wake.stageAtWake;
    // A request retained at its source before the upgrade is the only other queued form; a
    // held entry reports its own reason on the member row, so it is not repeated here.
    const queued = task?.pendingTransition?.coordination?.reason === 'waiting-for-slot';
    const reserved = activation !== undefined ? coordinationReservedSet(hub as HubState, plan, activation.id) : new Set<string>();
    const woken = wake !== undefined && (stillInWakeStage || reserved.has(memberId));
    statuses.set(memberId, {
      woken,
      ...(woken && wake !== undefined ? { wokenAt: wake.at } : {}),
      waitingForSlot: queued || (noSlot.has(memberId) && wake === undefined && finishedAt === undefined),
      finished: finishedAt !== undefined,
      ...(finishedAt === undefined ? {} : { finishedAt }),
    });
  }
  return statuses;
}

/**
 * Every member of one plan with its compact Hub metadata. The card, its board, its
 * stage, and its project all resolve on the card's own board, so a plan spanning two
 * boards never reports a homonymous stage id as this board's stage.
 */
function memberViews(hub: Pick<HubState, 'tasks' | 'boards' | 'coordination'>, plan: CoordinationPlan, gates: readonly CoordinationGate[], holds: ReadonlyMap<string, ActualHold>): CoordinationBoardMemberView[] {
  const statuses = memberStatuses(hub, plan);
  return plan.members.map(taskId => {
    const task = hub.tasks.find(value => value.id === taskId);
    const board = task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
    const stage = task === undefined || board === undefined ? undefined : board.workflow.columns.find(column => column.id === task.columnId);
    const status = statuses.get(taskId);
    return {
      taskId,
      ...(task === undefined ? {} : { title: task.title }),
      ...(board === undefined ? {} : { boardId: board.id, boardName: board.name }),
      ...(task === undefined ? {} : { projectId: task.projectId }),
      ...(stage === undefined ? {} : { stageId: stage.id, stageName: stage.name }),
      gated: gates.some(gate => gate.taskId === taskId),
      held: holds.has(taskId),
      ...(status?.woken === true ? { woken: true, ...(status.wokenAt === undefined ? {} : { wokenAt: status.wokenAt }) } : {}),
      ...(status?.woken === true && task !== undefined && plan.lastActive?.wakes?.find(wake => wake.taskId === taskId)?.stageAtWake === task.columnId && task.heldEntry === undefined ? { notMoved: true } : {}),
      ...(task?.heldEntry === undefined ? {} : { heldEntry: { reason: task.heldEntry.hold.reason === 'waiting-for-slot' ? 'waiting-for-slot' as const : 'waiting-for-milestone' as const, since: task.heldEntry.since } }),
      ...(status?.waitingForSlot === true ? { waitingForSlot: true } : {}),
      ...(status?.finished === true ? { finished: true, ...(status.finishedAt === undefined ? {} : { finishedAt: status.finishedAt }) } : {}),
    };
  });
}

/** What one member waits for: the first missing milestone by gate and prerequisite order, and how many others remain. */
export interface CoordinationMemberBlock {
  readonly taskId: string;
  readonly stage: string;
  readonly moreMissing?: number;
}

/**
 * For every member of one plan, the first milestone it still needs. A member waits on the gates of
 * the stage it sits in and of the stages it can enter next, and a held entry waits on its own gate.
 * Reads the Hub in place and returns only members that wait for a milestone.
 */
export function memberBlocks(hub: Pick<HubState, 'tasks' | 'boards' | 'coordination'>, plan: CoordinationPlan): Map<string, CoordinationMemberBlock> {
  const blocks = new Map<string, CoordinationMemberBlock>();
  const gates = displayedGates(plan);
  for (const memberId of plan.members) {
    if (plan.finished?.[memberId] !== undefined) continue;
    const task = hub.tasks.find(value => value.id === memberId);
    const board = task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
    if (task === undefined || board === undefined) continue;
    const relevant = new Set<string>();
    const current = currentStageIdentity(board, task.columnId);
    if (current !== undefined) relevant.add(current);
    for (const target of ownedStageTargets(board.workflow, task.columnId)) relevant.add(currentStageIdentity(board, target) ?? target);
    if (task.heldEntry?.hold.gateId !== undefined) {
      const held = gates.find(gate => gate.id === task.heldEntry!.hold.gateId);
      if (held !== undefined) relevant.add(held.stage.stageIdentity);
    }
    const missing: Array<{ taskId: string; stageIdentity: string; columnId: string }> = [];
    for (const gate of gates) {
      if (gate.taskId !== memberId || !relevant.has(gate.stage.stageIdentity)) continue;
      for (const prerequisite of gate.prerequisites) {
        if (reachedCoordinationStage(hub, prerequisite.taskId, prerequisite.stage.stageIdentity)) continue;
        missing.push({ taskId: prerequisite.taskId, stageIdentity: prerequisite.stage.stageIdentity, columnId: prerequisite.stage.columnId });
      }
    }
    const first = missing[0];
    if (first === undefined) continue;
    const milestoneBoard = cardBoard(hub as HubState, first.taskId);
    const stage = milestoneBoard === undefined ? undefined : resolveCoordinationStage(milestoneBoard, { columnId: first.columnId, stageIdentity: first.stageIdentity });
    blocks.set(memberId, { taskId: first.taskId, stage: stage?.name ?? first.columnId, ...(missing.length > 1 ? { moreMissing: missing.length - 1 } : {}) });
  }
  return blocks;
}

/** The plan summary the planning drawer reads without expanding any paragraph. */
function planSummary(hub: HubState, plan: CoordinationPlan, achievable: ReadonlySet<string>, holds: ReadonlyMap<string, ActualHold>): CoordinationBoardPlanView {
  const owner = hub.tasks.find(task => task.id === plan.ownerTaskId);
  const gates = displayedGates(plan);
  const held: CoordinationBoardHeldView[] = [];
  for (const [taskId, hold] of holds) {
    const task = hub.tasks.find(value => value.id === taskId);
    const gate = hold.gateId === undefined ? undefined : gates.find(value => value.id === hold.gateId) ?? plan.gates.find(value => value.id === hold.gateId);
    // The hold resolves on the held card's own board: its origin stage, the guarded
    // destination, and the board identity a client needs to open the card.
    const board = task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
    const origin = task === undefined || board === undefined ? undefined : board.workflow.columns.find(column => column.id === task.columnId);
    const gateStage = gate === undefined || board === undefined ? undefined : resolveCoordinationStage(board, gate.stage);
    const destination = gateStage ?? (board === undefined ? undefined : board.workflow.columns.find(column => column.id === hold.stageColumnId));
    const reason = hold.waitingForSlot === true
      ? 'Waiting for a free slot.'
      : gate === undefined
        ? (plan.state === 'active' ? 'Waiting for its entry gate.' : 'Waiting for the plan to start.')
        : holdReason(hub, gate, plan, achievable);
    held.push({
      kind: hold.kind, planId: plan.id, ...(hold.gateId === undefined ? {} : { gateId: hold.gateId }),
      taskId,
      ...(task === undefined ? {} : { taskTitle: task.title }),
      ...(board === undefined ? {} : { boardId: board.id, boardName: board.name }),
      ...(task === undefined ? {} : { projectId: task.projectId }),
      ...(origin === undefined ? {} : { originStageId: origin.id, originStageName: origin.name }),
      planRevision: plan.state === 'active' ? plan.revision : effectiveCoordinationRules(plan)?.revision ?? plan.revision,
      destinationStageId: destination?.id ?? hold.stageColumnId,
      ...(destination === undefined ? {} : { destinationStageName: destination.name }),
      reason,
    });
  }
  const validation = validateCoordinationPlan(hub, plan);
  const structural = structuralFindings(hub, plan);
  const findings = [
    ...structural,
    ...(validation.ok ? [] : validation.findings.filter(finding => !structural.some(value => value.code === finding.code && value.gateId === finding.gateId && value.message === finding.message))),
  ];
  const views = memberViews(hub, plan, gates, holds);
  const activation = plan.lastActive?.activation;
  return {
    id: plan.id, ownerTaskId: plan.ownerTaskId, ...(owner === undefined ? {} : { ownerTitle: owner.title }),
    state: plan.state, revision: plan.revision,
    ...(plan.lastActive === undefined ? {} : { activeRevision: plan.lastActive.revision }),
    members: plan.members.length, memberIds: [...plan.members], memberViews: views,
    held: held.length, issues: findings.length, holds: held,
    slots: coordinationPlanSlots(hub, plan),
    woken: views.filter(view => view.woken === true).length,
    waiting: views.filter(view => view.waitingForSlot === true).length,
    finished: views.filter(view => view.finished === true).length,
    ...(activation === undefined ? {} : { activation: { id: activation.id, at: activation.at, maxParallel: activation.maxParallel } }),
    findings,
  };
}

/** The bounded coordination projection one board carries: global plans, local gates. */
export function boardCoordinationView(hub: Pick<HubState, 'coordination' | 'tasks' | 'boards'>, board: Board): CoordinationBoardView {
  const state = hub as HubState;
  const achievable = achievableEntryFacts(state);
  const plans = (hub.coordination?.plans ?? []).filter(plan => {
    if (plan.ownerTaskId !== undefined && state.tasks.find(task => task.id === plan.ownerTaskId)?.boardId === board.id) return true;
    if (plan.members.some(member => state.tasks.find(task => task.id === member)?.boardId === board.id)) return true;
    return plan.gates.some(gate => state.tasks.find(task => task.id === gate.taskId)?.boardId === board.id);
  });
  const holdsByPlan = new Map(plans.map(plan => [plan.id, actualHolds(state, plan)]));
  const gatesByTask: Record<string, CoordinationBoardGateView[]> = {};
  for (const plan of plans) {
    for (const gate of displayedGates(plan)) {
      if (state.tasks.find(task => task.id === gate.taskId)?.boardId !== board.id) continue;
      (gatesByTask[gate.taskId] ??= []).push(gateView(state, plan, gate, achievable, holdsByPlan.get(plan.id)!));
    }
  }
  const releasesByTask: Record<string, ReturnType<typeof releaseView>[]> = {};
  for (const task of state.tasks) {
    if (task.boardId !== board.id) continue;
    const releases = releasesOfTask(state, task.id).map(releaseView);
    if (releases.length > 0) releasesByTask[task.id] = releases;
  }
  return {
    plans: plans.map(plan => planSummary(state, plan, achievable, holdsByPlan.get(plan.id)!)),
    gatesByTask,
    releasesByTask,
  };
}

/** One member card's gates with their full paragraphs and release history. */
export function taskCoordinationDetail(hub: HubState, board: Board, taskId: string): CoordinationTaskDetailView {
  const gates: CoordinationTaskGateDetail[] = [];
  const achievable = achievableEntryFacts(hub);
  for (const plan of hub.coordination?.plans ?? []) {
    const rules = effectiveCoordinationRules(plan);
    const shown = plan.state === 'draft' ? plan.gates : rules?.gates ?? [];
    const authored = plan.state === 'stopped' && rules !== undefined && plan.revision !== rules.revision ? plan.gates.filter(gate => !shown.some(value => value.id === gate.id)) : [];
    const holds = actualHolds(hub, plan);
    for (const gate of [...shown, ...authored]) {
      if (gate.taskId !== taskId) continue;
      const destination = resolveCoordinationStage(board, gate.stage);
      const issues = gateFindings(hub, gate).map(finding => finding.message);
      const authoredFacts = authoredGateFacts(plan, gate);
      const card = hub.tasks.find(value => value.id === taskId);
      const releases = releasesOfTask(hub, taskId).filter(release => release.gateId === gate.id).map(releaseView);
      const hold = holds.get(taskId);
      const held = hold?.gateId === gate.id;
      gates.push({
        planId: plan.id, gateId: gate.id, planState: plan.state,
        planRevision: rules?.revision ?? plan.revision,
        ...authoredFacts,
        boardId: board.id, boardName: board.name,
        ...(card === undefined ? {} : { projectId: card.projectId }),
        destinationStageId: gate.stage.columnId,
        ...(destination === undefined ? {} : { destinationStageName: destination.name }),
        paragraph: gate.unlockContext,
        held,
        ...(held && hold?.waitingForSlot === true ? { waitingForSlot: true } : {}),
        ...(gate.updatedAt === undefined ? {} : { updatedAt: gate.updatedAt }),
        issues, milestones: milestoneViews(hub, gate, achievable),
        releases,
      });
    }
  }
  const plan = (hub.coordination?.plans ?? []).find(value => value.members.includes(taskId) || value.gates.some(gate => gate.taskId === taskId));
  return {
    taskId,
    ...(plan === undefined ? {} : { planId: plan.id, planState: plan.state }),
    ...(plan?.finished?.[taskId] === undefined ? {} : { finished: true }),
    gates,
    releases: releasesOfTask(hub, taskId).map(releaseView),
  };
}

/** The planning card's overview, with each member row's gates across the Hub. */
export function planCoordinationDetail(hub: HubState, plan: CoordinationPlan): CoordinationPlanDetailView | undefined {
  const achievable = achievableEntryFacts(hub);
  const holds = actualHolds(hub, plan);
  const summary = planSummary(hub, plan, achievable, holds);
  const gates = displayedGates(plan);
  const membersDetail = plan.members.map(taskId => {
    const task = hub.tasks.find(value => value.id === taskId);
    const board = task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
    const stage = task === undefined || board === undefined ? undefined : board.workflow.columns.find(column => column.id === task.columnId);
    const view = summary.memberViews?.find(member => member.taskId === taskId);
    return {
      taskId,
      ...(task === undefined ? {} : { title: task.title }),
      ...(board === undefined ? {} : { boardName: board.name }),
      ...(stage === undefined ? {} : { stageName: stage.name }),
      ...(view?.woken === true ? { woken: true } : {}),
      ...(view?.woken === true && view.wokenAt !== undefined ? { wokenAt: view.wokenAt } : {}),
      ...(task?.stageEntry === undefined ? {} : { inStageSince: new Date(task.stageEntry.enteredAt).toISOString() }),
      // The wake has not been acted on while the card still sits in the stage it was woken in.
      ...(view?.woken === true && task !== undefined && plan.lastActive?.wakes?.find(wake => wake.taskId === taskId)?.stageAtWake === task.columnId ? { notMoved: true } : {}),
      // A held entry, including a resumed card waiting for a slot, is a hold the person can read.
      ...(task?.heldEntry === undefined ? {} : { heldEntry: { reason: task.heldEntry.hold.reason === 'waiting-for-slot' ? 'waiting-for-slot' as const : 'waiting-for-milestone' as const, since: task.heldEntry.since } }),
      ...(view?.finished === true ? { finished: true } : {}),
      ...(view?.waitingForSlot === true || task?.heldEntry?.hold.reason === 'waiting-for-slot' ? { waitingForSlot: true } : {}),
      gates: gates.filter(gate => gate.taskId === taskId).map(gate => gateView(hub, plan, gate, achievable, holds)),
    };
  });
  return { ...summary, membersDetail };
}
