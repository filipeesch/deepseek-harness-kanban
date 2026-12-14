import type { Column, Task } from '../../shared/types.js';
import type {
  CoordinationAutoStartGateState,
  CoordinationAutoStartSkipReason,
  CoordinationAutoStartSlots,
  CoordinationBoardGateView,
  CoordinationBoardHeldView,
  CoordinationBoardPlanView,
  CoordinationBoardView,
  CoordinationPlanState,
  CoordinationReleaseOutcome,
  CoordinationReleaseView,
} from '../../shared/coordination.js';
import type { CoordinationView } from '../page-state.js';

/**
 * How the planning drawer and the member drawer read a Coordination Plan.
 *
 * This module owns what a plan fact means on screen — the compact index rows, a
 * gate's state word, its milestones, and its release history — and nothing else:
 * it takes no React state, reads no clock, and writes nothing. A row is a pure
 * function of the bounded board projection the snapshot already carries.
 */

/** A card the index cannot name reads with the same neutral title the board uses. */
export const UNTITLED_CARD = 'Untitled card';

export type CoordinationRowTone = 'hold' | 'issue' | 'member';

/** One compact index row; the overview never carries a gate paragraph. */
export interface CoordinationIndexRow {
  /** Stable within one overview, so a return can focus the row it left. */
  readonly key: string;
  /** The card this row opens; absent when the projection can no longer name it. */
  readonly taskId?: string;
  /**
   * The board the card lives on, when the Hub projection names it. A navigation
   * across boards reads it; it is never derived from this board's own stage ids.
   */
  readonly boardId?: string;
  readonly title: string;
  /** The card's current stage, which is where a hold leaves it. */
  readonly origin?: string;
  readonly destination?: string;
  /** The written reason: the hold, the issue, or the member summary. */
  readonly reason?: string;
  /** The kind of an actual hold, so an entry wait is never confused with a scripted or first-start one. */
  readonly kind?: CoordinationBoardHeldView['kind'];
  /** The hold kind as a person reads it. */
  readonly kindLabel?: string;
  /** The card's board, when it differs from the board this overview is read on. */
  readonly boardName?: string;
  /** The read-only automatic-start state of a member's gate, when one applies. */
  readonly autoStartState?: CoordinationAutoStartGateState;
  readonly autoStartLabel?: string;
  /** Why a ready automatic-start gate is not starting now. */
  readonly autoStartReasonLabel?: string;
  readonly tone: CoordinationRowTone;
}

export interface CoordinationPlanOverview {
  readonly planId: string;
  readonly state: CoordinationPlanState;
  readonly stateLabel: string;
  /** The authored revision; for a stopped plan this is the revision pending Start. */
  readonly revisionLabel: string;
  /** The last revision Start activated, or the fact that none ever was. */
  readonly activeRevisionLabel?: string;
  /** The revision a stopped plan will activate, distinguished from the active one. */
  readonly pendingRevisionLabel?: string;
  readonly summary: string;
  /** The plan's in-progress slots, when the projection carries them. */
  readonly slots?: CoordinationAutoStartSlots;
  readonly slotsLabel?: string;
  readonly counts: Readonly<Record<CoordinationView, number>>;
  readonly rows: Readonly<Record<CoordinationView, readonly CoordinationIndexRow[]>>;
}

/** The state word one gate shows; each is a distinct fact, never only a color. */
export type CoordinationGateState = 'draft' | 'held' | 'waiting-for-start' | 'future' | 'ready-waiting' | 'auto-started' | 'released-pending' | 'confirmed' | 'unconfirmed' | 'recorded-without-turn';

/** The written reason a ready automatic-start gate waits. */
export function autoStartReasonLabel(reason: CoordinationAutoStartSkipReason): string {
  switch (reason) {
    case 'not-startable': return 'No direct configured route from the current stage.';
    case 'busy': return 'The card is busy or paused.';
    case 'no-slot': return 'No in-progress slot is free.';
    case 'invalid': return 'The gate has an invalid reference.';
  }
}

/** The read-only label of an automatic-start state. */
export function autoStartStateLabel(state: CoordinationAutoStartGateState): string {
  return state === 'auto-started' ? 'Started automatically' : 'Ready, waiting for a slot';
}

/** A verified fact is reached; a future possibility is only reachable; a broken reference is invalid. */
export type CoordinationMilestoneState = 'reached' | 'reachable' | 'missing' | 'invalid';

export interface CoordinationMilestoneRow {
  readonly key: string;
  /** The milestone card this row opens; absent when the card no longer exists. */
  readonly taskId?: string;
  /** The board the milestone card lives on, when the Hub projection names it. */
  readonly boardId?: string;
  readonly title: string;
  readonly stage?: string;
  /** The card's board, named only when it differs from the board this section is read on. */
  readonly boardName?: string;
  readonly state: CoordinationMilestoneState;
  readonly stateLabel: string;
}

export interface CoordinationReleaseRow {
  readonly key: string;
  /** The gate that froze this release, when the card still lists it. */
  readonly gateId?: string;
  /** The gate a release belongs to, or the fact that the gate no longer exists. */
  readonly gateLabel: string;
  readonly revisionLabel: string;
  /** The paragraph frozen with the release; rendered verbatim, never re-derived from the gate. */
  readonly paragraph: string;
  readonly outcome: CoordinationReleaseOutcome;
  readonly outcomeLabel: string;
  /** The release began with an automatic start. */
  readonly origin?: 'auto-start';
  readonly originLabel?: string;
  readonly moment: string;
  readonly deliveredMoment?: string;
}

/** One gate of a member card, with its full paragraph and its recorded deliveries. */
export interface CoordinationGateDetail {
  readonly key: string;
  readonly planId: string;
  readonly gateId: string;
  readonly planState: CoordinationPlanState;
  /** The destination this rule guards, as a person reads it. */
  readonly title: string;
  readonly destination: string;
  readonly currentStage?: string;
  /** Current stage to destination, so the row states both ends of the rule. */
  readonly route: string;
  readonly state: CoordinationGateState;
  readonly stateLabel: string;
  /** The read-only automatic-start state and its written reason. */
  readonly autoStartState?: CoordinationAutoStartGateState;
  readonly autoStartLabel?: string;
  readonly autoStartReason?: CoordinationAutoStartSkipReason;
  readonly autoStartReasonLabel?: string;
  /** Why an actual held rule waits, distinguishing Start-only from a missing milestone. */
  readonly holdReason?: string;
  readonly issues: readonly string[];
  /** The paragraph the effective revision delivers. */
  readonly paragraph: string;
  readonly revisionLabel: string;
  /** A stopped plan's pending authored revision, kept apart from the effective one. */
  readonly authoredRevision?: number;
  readonly authoredParagraph?: string;
  /** The pending revision removes this gate; the effective one still enforces it. */
  readonly pendingRemoval?: boolean;
  /** The board the guarded card lives on, when it differs from the board this section is read on. */
  readonly boardName?: string;
  readonly milestones: readonly CoordinationMilestoneRow[];
  readonly releases: readonly CoordinationReleaseRow[];
}

export interface CoordinationOverviewInput {
  readonly plan: CoordinationBoardPlanView;
  readonly gatesByTask: CoordinationBoardView['gatesByTask'];
  readonly tasks: readonly Pick<Task, 'id' | 'title' | 'columnId'>[];
  readonly columns: readonly Pick<Column, 'id' | 'name'>[];
  /** The board this overview is read on, so a card's own board is named only when it differs. */
  readonly currentBoardName?: string;
}

export interface CoordinationGatesInput {
  readonly taskId: string;
  readonly gates: readonly CoordinationBoardGateView[] | undefined;
  readonly tasks: readonly Pick<Task, 'id' | 'title' | 'columnId'>[];
  readonly columns: readonly Pick<Column, 'id' | 'name'>[];
  /** The board this section is read on, so a card's own board is named only when it differs. */
  readonly currentBoardName?: string;
}

/** The stage name the board defines now, or the identifier a removed stage left behind. */
function stageName(columns: readonly Pick<Column, 'id' | 'name'>[], id: string): string {
  return columns.find(column => column.id === id)?.name ?? id;
}

function cardTitle(task: Pick<Task, 'title'> | undefined): string {
  return task?.title ?? UNTITLED_CARD;
}

function currentStage(task: Pick<Task, 'columnId'> | undefined, columns: readonly Pick<Column, 'id' | 'name'>[]): string | undefined {
  return task === undefined ? undefined : stageName(columns, task.columnId);
}

function byTitle(left: CoordinationIndexRow, right: CoordinationIndexRow): number {
  if (left.title !== right.title) return left.title < right.title ? -1 : 1;
  return left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
}

/** The kind of an actual hold, as a person reads it. */
export function coordinationHoldKindLabel(kind: CoordinationBoardHeldView['kind']): string {
  switch (kind) {
    case 'entry': return 'Entry gate';
    case 'scripted': return 'Scripted result';
    case 'first-start': return 'Waiting to start';
  }
}

/**
 * The held rows: only a request the host actually retains, never a future rule. The
 * origin and destination are the ones the projection resolved on the card's own board,
 * so a held card on another board reads its true route instead of this board's stage.
 */
function heldRows(plan: CoordinationBoardPlanView, tasks: CoordinationOverviewInput['tasks'], columns: CoordinationOverviewInput['columns'], boardName?: string): CoordinationIndexRow[] {
  return plan.holds.map(hold => {
    const task = tasks.find(value => value.id === hold.taskId);
    const origin = hold.originStageName ?? currentStage(task, columns);
    // Only the projection's board identity proves the card is in this Hub; a hold that
    // names a board without one is stated and never linked.
    const targetBoardId = hold.boardId;
    const navigable = task !== undefined || targetBoardId !== undefined;
    return {
      key: 'held:' + (hold.gateId ?? hold.taskId),
      ...(navigable ? { taskId: hold.taskId } : {}),
      ...(navigable && targetBoardId !== undefined ? { boardId: targetBoardId } : {}),
      title: hold.taskTitle ?? cardTitle(task),
      ...(origin === undefined ? {} : { origin }),
      destination: hold.destinationStageName ?? hold.destinationStageId,
      reason: hold.reason,
      kind: hold.kind,
      kindLabel: coordinationHoldKindLabel(hold.kind),
      // The hold names the card's own board; it is shown only when that is not this board.
      ...(hold.boardName === undefined || hold.boardName === boardName ? {} : { boardName: hold.boardName }),
      tone: 'hold' as const,
    };
  }).sort(byTitle);
}

/**
 * The issue rows: an invalid reference any gate reports, and a delivery the host
 * could not confirm. Both are independent of the hold index, so an invalid held
 * gate appears in both, while an unconfirmed entry is not held at all.
 */
function issueRows(plan: CoordinationBoardPlanView, gatesByTask: CoordinationOverviewInput['gatesByTask'], tasks: CoordinationOverviewInput['tasks'], columns: CoordinationOverviewInput['columns'], boardName?: string): CoordinationIndexRow[] {
  const rows: CoordinationIndexRow[] = [];
  for (const [taskId, gates] of Object.entries(gatesByTask)) {
    for (const gate of gates) {
      if (gate.planId !== plan.id) continue;
      const task = tasks.find(value => value.id === taskId);
      const destination = gate.destinationStageName ?? gate.destinationStageId;
      const title = cardTitle(task);
      gate.issues.forEach((message, index) => {
        rows.push({
          key: 'issue:' + gate.gateId + ':' + index,
          ...(task === undefined ? {} : { taskId: task.id }),
          title,
          ...(task === undefined ? {} : { origin: currentStage(task, columns) }),
          destination,
          reason: message,
          ...(gate.boardName === undefined || gate.boardName === boardName ? {} : { boardName: gate.boardName }),
          tone: 'issue',
        });
      });
      for (const release of gate.releases) {
        if (release.outcome !== 'unconfirmed') continue;
        rows.push({
          key: 'unconfirmed:' + release.id,
          ...(task === undefined ? {} : { taskId: task.id }),
          title,
          destination,
          reason: 'Delivery unconfirmed for revision ' + release.planRevision + '.',
          ...(gate.boardName === undefined || gate.boardName === boardName ? {} : { boardName: gate.boardName }),
          tone: 'issue',
        });
      }
    }
  }
  // A plan-level finding has no gate to attach to, so it names the plan itself.
  plan.findings.forEach((finding, index) => {
    if (finding.gateId !== undefined) return;
    rows.push({
      key: 'finding:' + index,
      title: plan.ownerTitle ?? UNTITLED_CARD,
      reason: finding.message,
      tone: 'issue',
    });
  });
  return rows.sort(byTitle);
}

/**
 * The member rows: every member of the plan, whether or not this board carries its
 * card. The Hub projection supplies each member's board, stage, and project, so a
 * member on another board is listed with its true stage and can be opened there.
 * A card the Hub cannot resolve is stated as a member but never linked.
 */
function memberRows(plan: CoordinationBoardPlanView, gatesByTask: CoordinationOverviewInput['gatesByTask'], tasks: CoordinationOverviewInput['tasks'], columns: CoordinationOverviewInput['columns'], boardName?: string): CoordinationIndexRow[] {
  const projected = plan.memberIds ?? [];
  const views = new Map((plan.memberViews ?? []).map(member => [member.taskId, member]));
  const memberIds = new Set<string>([...projected, ...views.keys(), ...Object.keys(gatesByTask), ...plan.holds.map(hold => hold.taskId)]);
  const held = new Map(plan.holds.map(hold => [hold.taskId, hold]));
  const rows: CoordinationIndexRow[] = [];
  for (const taskId of memberIds) {
    // Another plan's gate on this card is not a member row of this plan.
    const gates = (gatesByTask[taskId] ?? []).filter(gate => gate.planId === plan.id);
    const hold = held.get(taskId);
    const task = tasks.find(value => value.id === taskId);
    const member = views.get(taskId);
    // A member on another board has no local card; the Hub metadata is what names it.
    if (task === undefined && hold === undefined && gates.length === 0 && member === undefined) continue;
    // A member that authors no gate yet is still a member; All cards lists it.
    if (gates.length === 0 && hold === undefined && !projected.includes(taskId) && member === undefined) continue;
    const destinations = gates.map(gate => gate.destinationStageName ?? gate.destinationStageId);
    // A member gated on its own board carries no local gate here; the row never claims
    // it authors no gate at all.
    const reason = hold !== undefined
      ? 'Held for ' + (hold.destinationStageName ?? hold.destinationStageId) + '.'
      : gates.length === 0
        ? (member?.gated === true ? 'Gate on its own board; no entry gate on this board.' : 'Member of this plan; no entry gate yet.')
        : gates.length === 1 ? 'Gate for ' + destinations[0] + '.' : gates.length + ' entry gates.';
    // The projection's board identity is the only proof the card exists in this Hub.
    const targetBoardId = member?.boardId ?? hold?.boardId;
    const navigable = task !== undefined || targetBoardId !== undefined;
    const origin = member?.stageName ?? currentStage(task, columns);
    const cardBoardName = member?.boardName ?? hold?.boardName;
    const autoStarted = gates.find(value => value.autoStartState === 'auto-started');
    const autoWaiting = gates.find(value => value.autoStartState === 'ready-waiting');
    const autoGate = autoStarted ?? autoWaiting;
    const autoStartReason = autoWaiting?.autoStartReason === undefined ? undefined : autoStartReasonLabel(autoWaiting.autoStartReason);
    const autoStartReasonText = autoStartReason ?? (autoWaiting === undefined ? undefined : 'Waiting for the host to admit the start.');
    rows.push({
      key: 'member:' + taskId,
      ...(navigable ? { taskId } : {}),
      ...(navigable && targetBoardId !== undefined ? { boardId: targetBoardId } : {}),
      title: member?.title ?? (hold?.taskTitle ?? cardTitle(task)),
      ...(origin === undefined ? {} : { origin }),
      ...(destinations.length === 1 ? { destination: destinations[0] } : {}),
      reason,
      ...(cardBoardName === undefined || cardBoardName === boardName ? {} : { boardName: cardBoardName }),
      ...(autoGate?.autoStartState === undefined ? {} : {
        autoStartState: autoGate.autoStartState,
        autoStartLabel: autoStartStateLabel(autoGate.autoStartState),
        ...(autoStartReasonText === undefined ? {} : { autoStartReasonLabel: autoStartReasonText }),
      }),
      tone: hold !== undefined ? 'hold' : 'member',
    });
  }
  return rows.sort(byTitle);
}

function stateLabel(state: CoordinationPlanState): string {
  return state === 'active' ? 'Active' : state === 'draft' ? 'Draft' : 'Stopped';
}

/** The planning overview one planning card reads, without expanding any paragraph. */
export function buildCoordinationOverview(input: CoordinationOverviewInput): CoordinationPlanOverview {
  const { plan, gatesByTask, tasks, columns, currentBoardName } = input;
  const held = heldRows(plan, tasks, columns, currentBoardName);
  const issues = issueRows(plan, gatesByTask, tasks, columns, currentBoardName);
  const all = memberRows(plan, gatesByTask, tasks, columns, currentBoardName);
  const counts: Record<CoordinationView, number> = { held: held.length, issues: issues.length, all: plan.members };
  const revisionLabel = plan.state === 'stopped' ? 'Pending revision ' + plan.revision : 'Revision ' + plan.revision;
  const pendingRevisionLabel = plan.state === 'stopped' ? 'Revision ' + plan.revision : undefined;
  const activeRevisionLabel = plan.state === 'stopped'
    ? plan.activeRevision === undefined ? 'No active revision yet' : 'Last active revision ' + plan.activeRevision
    : plan.state === 'draft' ? 'No active revision yet' : undefined;
  const summaryParts = [counts.all + (counts.all === 1 ? ' member' : ' members'), counts.held + ' held', counts.issues + (counts.issues === 1 ? ' issue' : ' issues')];
  return {
    planId: plan.id,
    state: plan.state,
    stateLabel: stateLabel(plan.state),
    revisionLabel,
    ...(activeRevisionLabel === undefined ? {} : { activeRevisionLabel }),
    ...(pendingRevisionLabel === undefined ? {} : { pendingRevisionLabel }),
    summary: summaryParts.join(' · '),
    ...(plan.slots === undefined ? {} : { slots: plan.slots, slotsLabel: plan.slots.used + ' of ' + plan.slots.limit + ' slots in progress' }),
    counts,
    rows: { held, issues, all },
  };
}

/** One release outcome as text; delivery pending, delivered, unconfirmed, and no turn stay distinct. */
export function releaseOutcomeLabel(outcome: CoordinationReleaseOutcome): string {
  switch (outcome) {
    case 'pending': return 'Delivery pending';
    case 'confirmed': return 'Delivered';
    case 'unconfirmed': return 'Delivery unconfirmed';
    case 'no-turn': return 'Recorded without an agent turn';
  }
}

/**
 * One gate's state word. A draft never claims an active hold even when the board
 * projection still reports one; a released entry keeps its delivery outcome.
 */
function gateState(gate: CoordinationBoardGateView): { state: CoordinationGateState; label: string } {
  if (gate.planState === 'draft') return { state: 'draft', label: 'Draft' };
  if (gate.held) return { state: 'held', label: 'Held now' };
  if (gate.autoStartState !== undefined) return { state: gate.autoStartState, label: autoStartStateLabel(gate.autoStartState) };
  // The last committed release is the entry's current delivery fact.
  const latest = gate.releases[gate.releases.length - 1];
  if (latest !== undefined) {
    switch (latest.outcome) {
      case 'pending': return { state: 'released-pending', label: 'Released · delivery pending' };
      case 'confirmed': return { state: 'confirmed', label: 'Released · delivered' };
      case 'unconfirmed': return { state: 'unconfirmed', label: 'Released · delivery unconfirmed' };
      case 'no-turn': return { state: 'recorded-without-turn', label: 'Recorded · no agent turn' };
    }
  }
  // A stopped plan does not turn an unrequested rule into a queued hold: only Start can
  // release the request the plan actually retains.
  return { state: 'future', label: 'Future rule' };
}

/** A milestone's state word: a verified fact, a future possibility, a missing entry, or a broken reference. */
function milestoneState(milestone: CoordinationBoardGateView['milestones'][number]): { state: CoordinationMilestoneState; label: string } {
  if (milestone.invalid) return { state: 'invalid', label: 'Unavailable' };
  if (milestone.reached) return { state: 'reached', label: 'Reached' };
  if (milestone.reachable === true) return { state: 'reachable', label: 'Not yet — reachable' };
  return { state: 'missing', label: 'Missing' };
}

function milestoneRows(gate: CoordinationBoardGateView, tasks: CoordinationGatesInput['tasks'], currentBoardName?: string): CoordinationMilestoneRow[] {
  return gate.milestones.map((milestone, index) => {
    const task = tasks.find(value => value.id === milestone.taskId);
    const state = milestoneState(milestone);
    // The projection's board identity is what makes a milestone on another board
    // navigable; a reference the Hub cannot resolve stays stated and unlinked.
    const targetBoardId = milestone.boardId;
    const navigable = task !== undefined || targetBoardId !== undefined;
    return {
      key: gate.gateId + ':milestone:' + index,
      ...(navigable ? { taskId: milestone.taskId } : {}),
      ...(navigable && targetBoardId !== undefined ? { boardId: targetBoardId } : {}),
      title: milestone.title ?? (task === undefined ? milestone.taskId : task.title),
      ...(milestone.stageName === undefined ? {} : { stage: milestone.stageName }),
      ...(milestone.boardName === undefined || milestone.boardName === currentBoardName ? {} : { boardName: milestone.boardName }),
      state: state.state,
      stateLabel: state.label,
    };
  });
}

function releaseRow(release: CoordinationReleaseView, gate: { readonly gateId: string; readonly gateLabel: string } | undefined): CoordinationReleaseRow {
  return {
    key: release.id,
    ...(gate === undefined ? {} : { gateId: gate.gateId }),
    gateLabel: gate?.gateLabel ?? 'Removed gate',
    revisionLabel: 'Revision ' + release.planRevision,
    paragraph: release.paragraph,
    outcome: release.outcome,
    outcomeLabel: releaseOutcomeLabel(release.outcome),
    ...(release.origin === undefined ? {} : { origin: release.origin, originLabel: 'Started automatically' }),
    moment: release.at,
    ...(release.deliveredAt === undefined ? {} : { deliveredMoment: release.deliveredAt }),
  };
}

function releaseRows(gate: CoordinationBoardGateView): CoordinationReleaseRow[] {
  const label = { gateId: gate.gateId, gateLabel: 'Gate for ' + (gate.destinationStageName ?? gate.destinationStageId) };
  return [...gate.releases].reverse().map(release => releaseRow(release, label));
}

export interface CoordinationReleaseHistoryInput {
  /** Every release the board projection reports for the card, including a removed gate's. */
  readonly releases: readonly CoordinationReleaseView[] | undefined;
  /** The gates the card still lists, so a release inside one is named by it and the rest keep their frozen history. */
  readonly gates: readonly CoordinationGateDetail[];
}

/**
 * The card's own delivery history: every committed release, newest first. A release
 * whose gate is no longer listed keeps its frozen paragraph and is labeled removed.
 */
export function buildCoordinationReleaseHistory(input: CoordinationReleaseHistoryInput): CoordinationReleaseRow[] {
  const gateByRelease = new Map<string, CoordinationGateDetail>();
  for (const gate of input.gates) for (const release of gate.releases) gateByRelease.set(release.key, gate);
  return [...(input.releases ?? [])].reverse().map(release => {
    const gate = gateByRelease.get(release.id);
    return releaseRow(release, gate === undefined ? undefined : { gateId: gate.gateId, gateLabel: 'Gate for ' + gate.destination });
  });
}

/** Every gate of one member card, one section per guarded destination. */
export function buildCoordinationGates(input: CoordinationGatesInput): CoordinationGateDetail[] {
  const { taskId, gates, tasks, columns, currentBoardName } = input;
  const task = tasks.find(value => value.id === taskId);
  const ordered = [...(gates ?? [])].sort((left, right) => {
    // The rule that actually retains the request comes first; an unrequested future rule
    // stays below it and never competes with the current hold.
    if (left.held !== right.held) return left.held ? -1 : 1;
    const leftActive = left.autoStartState !== undefined ? 1 : 0;
    const rightActive = right.autoStartState !== undefined ? 1 : 0;
    if (leftActive !== rightActive) return rightActive - leftActive;
    const leftDestination = left.destinationStageName ?? left.destinationStageId;
    const rightDestination = right.destinationStageName ?? right.destinationStageId;
    return leftDestination < rightDestination ? -1 : leftDestination > rightDestination ? 1 : 0;
  });
  return ordered.map(gate => {
    const destination = gate.destinationStageName ?? gate.destinationStageId;
    const origin = currentStage(task, columns);
    const state = gateState(gate);
    return {
      key: gate.planId + ':' + gate.gateId,
      planId: gate.planId,
      gateId: gate.gateId,
      planState: gate.planState,
      title: 'Enter ' + destination,
      destination,
      ...(origin === undefined ? {} : { currentStage: origin }),
      route: origin === undefined ? destination : origin + ' → ' + destination,
      state: state.state,
      stateLabel: state.label,
      ...(gate.autoStartState === undefined ? {} : { autoStartState: gate.autoStartState, autoStartLabel: autoStartStateLabel(gate.autoStartState) }),
      ...(gate.autoStartReason === undefined ? {} : { autoStartReason: gate.autoStartReason }),
      ...(gate.autoStartState === 'ready-waiting'
        ? { autoStartReasonLabel: gate.autoStartReason === undefined ? 'Waiting for the host to admit the start.' : autoStartReasonLabel(gate.autoStartReason) }
        : {}),
      ...(gate.holdReason === undefined ? {} : { holdReason: gate.holdReason }),
      issues: [...gate.issues],
      paragraph: gate.paragraph,
      revisionLabel: 'Revision ' + gate.planRevision,
      ...(gate.authoredRevision === undefined ? {} : { authoredRevision: gate.authoredRevision }),
      ...(gate.authoredParagraph === undefined ? {} : { authoredParagraph: gate.authoredParagraph }),
      ...(gate.pendingRemoval === true ? { pendingRemoval: true } : {}),
      ...(gate.boardName === undefined || gate.boardName === currentBoardName ? {} : { boardName: gate.boardName }),
      milestones: milestoneRows(gate, tasks, currentBoardName),
      releases: releaseRows(gate),
    };
  });
}

/**
 * The neutral marker one card carries for an actual hold: the destination and the
 * written reason, never a future rule or a pending delivery. The hold itself is
 * the only trigger, so a card without one cannot show the marker.
 */
/** One request the task actually retains, and the plan or gate that explains it. */
interface TaskCoordinationHold {
  readonly kind: CoordinationBoardHeldView['kind'];
  readonly planId: string;
  readonly gateId?: string;
  readonly destinationColumnId?: string;
  readonly planState?: CoordinationPlanState;
}

/**
 * The actual hold one task carries, in the same precedence the board projection uses:
 * a planned first start wins over a scripted result, which wins over a gated entry.
 * A gate that merely exists is never a hold.
 */
function taskCoordinationHold(task: Task): TaskCoordinationHold | undefined {
  const deferred = task.deferredFirstStart;
  if (deferred?.status === 'held') return { kind: 'first-start', planId: deferred.planId, destinationColumnId: deferred.columnId };
  const scripted = task.scripted?.hold;
  if (scripted?.code === 'coordination-gate' && scripted.coordination !== undefined) {
    return {
      kind: 'scripted',
      planId: scripted.coordination.planId,
      gateId: scripted.coordination.gateId,
      planState: scripted.coordination.planState,
    };
  }
  const pending = task.pendingTransition?.coordination;
  if (pending !== undefined) {
    return {
      kind: 'entry',
      planId: pending.planId,
      gateId: pending.gateId,
      destinationColumnId: task.pendingTransition?.columnId,
      planState: pending.planState,
    };
  }
  return undefined;
}

export interface CoordinationHoldLabelInput {
  readonly task: Task;
  readonly coordination: CoordinationBoardView | undefined;
  /** The board's stages, so a planned first start with no gate still names its destination. */
  readonly columns?: readonly Pick<Column, 'id' | 'name'>[];
}

/**
 * The neutral marker one card carries for an actual hold: the kind, the destination,
 * and the written reason. Every actual hold kind presents the same marker, and a card
 * without one cannot show it.
 */
export function coordinationHoldLabel(input: CoordinationHoldLabelInput): string | undefined {
  const hold = taskCoordinationHold(input.task);
  if (hold === undefined) return undefined;
  const gate = hold.gateId === undefined
    ? undefined
    : (input.coordination?.gatesByTask[input.task.id] ?? []).find(value => value.planId === hold.planId && value.gateId === hold.gateId);
  const planState = hold.planState ?? input.coordination?.plans.find(value => value.id === hold.planId)?.state;
  const destination = gate !== undefined
    ? gate.destinationStageName ?? gate.destinationStageId
    : hold.destinationColumnId === undefined || input.columns === undefined
      ? undefined
      : stageName(input.columns, hold.destinationColumnId);
  if (destination === undefined) {
    if (hold.kind === 'entry') {
      return planState === 'stopped'
        ? 'Held by the coordination plan · Waiting for the plan to start.'
        : 'Held by the coordination plan.';
    }
    const noun = hold.kind === 'scripted' ? 'Scripted result held by the coordination plan' : 'Planned start held by the coordination plan';
    return noun + ' · ' + (planState === 'active' ? 'Waiting for its entry gate.' : 'Waiting for the plan to start.');
  }
  const prefix = hold.kind === 'entry'
    ? 'Held for '
    : hold.kind === 'scripted' ? 'Scripted result held for ' : 'Planned start held for ';
  if (gate !== undefined && gate.issues.length > 0) return prefix + destination + ' · ' + gate.issues[0]!;
  const missing = gate?.milestones.filter(milestone => !milestone.reached) ?? [];
  if (missing.length > 0) {
    const names = missing.map(milestone => (milestone.title ?? milestone.taskId) + (milestone.stageName === undefined ? '' : ' to enter ' + milestone.stageName)).join(', ');
    // A stopped plan also needs Start; never imply Start alone repairs a missing milestone.
    return planState === 'stopped' || gate?.planState === 'stopped'
      ? prefix + destination + ' · Waiting for the plan to start; still needs ' + names + '.'
      : prefix + destination + ' · Waiting for ' + names + '.';
  }
  if (planState === 'stopped' || gate?.planState === 'stopped') return prefix + destination + ' · Waiting for the plan to start.';
  return prefix + destination + ' · Waiting for its entry gate.';
}

/** The markers of every actually held card of one board, keyed by card id. */
export function coordinationHoldMarkers(coordination: CoordinationBoardView | undefined, tasks: readonly Task[], columns?: readonly Pick<Column, 'id' | 'name'>[]): Readonly<Record<string, string>> {
  const markers: Record<string, string> = {};
  for (const task of tasks) {
    const label = coordinationHoldLabel({ task, coordination, ...(columns === undefined ? {} : { columns }) });
    if (label !== undefined) markers[task.id] = label;
  }
  return markers;
}

/** Where a return to the overview puts focus: the row it left, otherwise the heading. */
export type CoordinationFocusTarget = { readonly kind: 'row'; readonly key: string } | { readonly kind: 'heading' };

/** The stored row wins only while it survives the projection and the restored filter. */
export function coordinationFocusTarget(rows: readonly CoordinationIndexRow[], storedKey: string | undefined): CoordinationFocusTarget {
  if (storedKey !== undefined && rows.some(row => row.key === storedKey)) return { kind: 'row', key: storedKey };
  return { kind: 'heading' };
}

/** The filter's visible label, so a count is legible without opening the index. */
export function coordinationFilterLabel(view: CoordinationView, counts: CoordinationPlanOverview['counts']): string {
  const base = view === 'held' ? 'Held' : view === 'issues' ? 'Issues' : 'All cards';
  return base + ' · ' + counts[view];
}
