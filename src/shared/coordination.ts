/**
 * The local Coordination Plan aggregate: reviewed revisions, stage-entry gates,
 * frozen releases, wake records, finished members, and the entry facts a
 * milestone is proven by.
 *
 * Every value here is local to one Hub. Nothing in this module is published,
 * exported with a workflow, or shared with a team.
 */

/** The lifecycle state of one plan. */
export const COORDINATION_PLAN_STATES = ['draft', 'active', 'stopped'] as const;
export type CoordinationPlanState = (typeof COORDINATION_PLAN_STATES)[number];

/** How a release reached the destination entry, and whether it is proven. */
export const COORDINATION_RELEASE_OUTCOMES = ['pending', 'confirmed', 'unconfirmed', 'no-turn'] as const;
export type CoordinationReleaseOutcome = (typeof COORDINATION_RELEASE_OUTCOMES)[number];

/** Defensive limits that keep one authored revision, one read, and one projection bounded. */
export const COORDINATION_LIMITS = {
  plansPerHub: 20,
  membersPerPlan: 100,
  /** One gate per member and reachable stage must fit in a plan of the largest size. */
  gatesPerPlan: 400,
  prerequisitesPerGate: 20,
  /** The write limit of one gate context: one short sentence. Stored longer text still loads and delivers. */
  paragraphLength: 300,
  /** The write limit of the general Start message; the per-card action lives in the gate context. */
  startMessageLength: 300,
  /** The write limit of the Stop halt message. */
  messageLength: 2000,
  gateReasonLength: 200,
  releasesPerPlan: 100,
  entryFactsPerHub: 20_000,
  minParallel: 1,
  maxParallel: 20,
  defaultMaxParallel: 6,
} as const;

/** Why one member cannot be woken right now. */
export type CoordinationWakeSkipReason =
  | 'finished'
  | 'terminal'
  | 'scripted'
  | 'busy'
  | 'paused'
  | 'pending-user'
  | 'relocating'
  | 'gate-pending'
  | 'no-slot'
  | 'no-route';

/** The slots one plan has in use out of its activation limit. */
export interface CoordinationSlots {
  readonly used: number;
  readonly limit: number;
  /** Initial-stage members woken in this activation that still hold a slot. */
  readonly reserved?: number;
}

/** One Start: the frozen message and parallelism limit of one activation. */
export interface CoordinationActivation {
  readonly id: string;
  readonly at: string;
  readonly message: string;
  readonly maxParallel: number;
}

/** One committed start message to one member, with the gate context it carried. */
export interface CoordinationWake {
  readonly taskId: string;
  readonly at: string;
  /** Gate identifiers whose paragraphs were delivered with this wake, once. */
  readonly gateIdsDelivered: readonly string[];
  /** The stage the member occupied when the wake was committed. */
  readonly stageAtWake: string;
  /** Whether the inter-card delivery was confirmed; an unconfirmed wake is retried. */
  confirmed: boolean;
  deliveredAt?: string;
  sessionId?: string;
}

/** One committed halt message to an in-progress member. */
export interface CoordinationHalt {
  readonly stopId: string;
  readonly at: string;
  readonly taskId: string;
  readonly message: string;
  confirmed: boolean;
  deliveredAt?: string;
  sessionId?: string;
}

/**
 * One stage as a plan names it: the authored identifier for reading, and the
 * stable board-scoped identity that survives a rename.
 */
export interface CoordinationStageRef {
  columnId: string;
  stageIdentity: string;
}

/** One card and stage whose verified entry satisfies a gate. */
export interface CoordinationPrerequisite {
  readonly id: string;
  readonly taskId: string;
  readonly stage: CoordinationStageRef;
}

/**
 * One gate: the member card and destination stage it guards, the milestones that
 * must be proven first, and the paragraph that entry delivers.
 */
export interface CoordinationGate {
  readonly id: string;
  /** The member card whose entry this gate guards. */
  readonly taskId: string;
  /** The destination stage this gate applies to. */
  readonly stage: CoordinationStageRef;
  readonly prerequisites: readonly CoordinationPrerequisite[];
  /** The paragraph delivered once, either with the wake or with the entry. */
  readonly unlockContext: string;
  /** When this gate was last authored; the changed-since read filters on it. */
  readonly updatedAt?: string;
}

/** The immutable rules of one activated revision. */
export interface CoordinationPlanSnapshot {
  readonly revision: number;
  readonly activatedAt: string;
  readonly members: readonly string[];
  readonly gates: readonly CoordinationGate[];
  /** The current wake-on-Start activation; absent on a legacy snapshot. */
  readonly activation?: CoordinationActivation;
  /** The wake records committed in this activation. */
  readonly wakes?: readonly CoordinationWake[];
}

/**
 * One authored plan. A draft has no effective gates; an active plan governs
 * entries from its current revision; a stopped plan still enforces its last
 * active snapshot but releases nothing until Start.
 */
export interface CoordinationPlan {
  id: string;
  /** The planning card that owns this plan. */
  ownerTaskId: string;
  /** The board whose stage identities every gate resolves against. */
  boardId: string;
  /** The project the owner card belongs to. */
  projectId: string;
  state: CoordinationPlanState;
  /** The authored revision, increasing with every accepted patch and activation. */
  revision: number;
  members: string[];
  gates: CoordinationGate[];
  /** Members that declared their plan work finished, mapped to the recorded time. */
  finished?: Record<string, string>;
  /** Members already woken by this plan, mapped to the time; a later Start never wakes them again unless reopened. */
  woken?: Record<string, string>;
  /** The once-only delivery ledger: member id -> gate id -> where its paragraph was delivered. */
  delivered?: Record<string, Record<string, 'wake' | 'entry'>>;
  /** Committed Stop halt messages, kept until delivered. */
  halts?: CoordinationHalt[];
  /** The immutable rules of the last activation; absent until the first Start. */
  lastActive?: CoordinationPlanSnapshot;
  createdAt: string;
  updatedAt: string;
}

/** The durable proof that one card entered one stable stage. */
export interface CoordinationEntryFact {
  /** The stage entry identity this fact proves, so a replay never records it twice. */
  entryId: string;
  taskId: string;
  columnId: string;
  stageIdentity: string;
  /** The entry identity the task recorded on the stage entry. */
  enteredAt: string;
  at: string;
}

/**
 * One committed release: the revision and paragraph frozen with the entry, and
 * the separately readable delivery outcome. It outlives edits of the gate.
 */
export interface CoordinationRelease {
  readonly id: string;
  readonly planId: string;
  readonly gateId: string;
  readonly planRevision: number;
  readonly taskId: string;
  readonly columnId: string;
  readonly stageIdentity: string;
  /** The destination entry this release belongs to. */
  readonly entryId?: string;
  /** The exact native delivery identity this release was admitted with. */
  readonly requestId?: string;
  readonly paragraph: string;
  /** Where the paragraph was delivered: with the wake, with this entry, or earlier. */
  readonly paragraphDelivered?: 'wake' | 'entry' | 'earlier';
  outcome: CoordinationReleaseOutcome;
  readonly at: string;
  deliveredAt?: string;
  /** The conversation whose first step carried the paragraph, once known. */
  sessionId?: string;
}

/** One retired card link, preserved inertly so no historical data is lost. */
export interface LegacyCoordinationLink {
  readonly id: string;
  readonly type: string;
  readonly from: string;
  readonly to: string;
}

/** The Hub-local coordination aggregate; absent on a Hub stored before the capability existed. */
export interface CoordinationState {
  plans: CoordinationPlan[];
  entries: CoordinationEntryFact[];
  releases: CoordinationRelease[];
  /** The inert copy of retired card links; never read as a scheduling rule. */
  legacyLinks?: LegacyCoordinationLink[];
}

/** Why one gated entry waits: a milestone is missing, the plan must be started, or no slot is free. */
export interface CoordinationHold {
  readonly planId: string;
  /** Absent when the hold is only the parallelism slot queue, with no gate. */
  readonly gateId?: string;
  readonly planRevision: number;
  /** The gate state the hold was evaluated against. */
  readonly planState: Exclude<CoordinationPlanState, 'draft'>;
  readonly missing: ReadonlyArray<{ readonly prerequisiteId: string; readonly taskId: string; readonly stageIdentity: string }>;
  /** Present when the transition is held only by the parallelism limit. */
  readonly reason?: 'waiting-for-slot';
  readonly at: string;
}

/** One authored gate a caller submits to a create or patch. */
export interface CoordinationGateInput {
  readonly id?: string;
  readonly taskId: string;
  readonly columnId: string;
  readonly prerequisites?: ReadonlyArray<{ readonly taskId: string; readonly columnId: string }>;
  readonly unlockContext: string;
}

/** The members, gates, and reopen operations one patch changes atomically. */
export interface CoordinationPlanPatch {
  readonly expectedRevision: number;
  readonly addMembers?: readonly string[];
  readonly removeMembers?: readonly string[];
  readonly upsertGates?: readonly CoordinationGateInput[];
  readonly removeGates?: readonly string[];
  readonly reopenMembers?: readonly string[];
}

/**
 * One milestone card as a board refresh reports it: the card, the board it lives on,
 * and whether the verified entry is reached. The board identity is what lets a client
 * open the card from whichever board it is reading the plan on.
 */
export interface CoordinationBoardMilestoneView {
  readonly taskId: string;
  readonly title?: string;
  /** The board the milestone card actually lives on; absent when the Hub cannot resolve it. */
  readonly boardId?: string;
  readonly boardName?: string;
  /** The milestone card's project, resolved on its own board. */
  readonly projectId?: string;
  /** The stage the milestone names, resolved on the card's board: its id and current name. */
  readonly stageId?: string;
  readonly stageName?: string;
  readonly reached: boolean;
  /** A verified fact is reached; this is only a future possibility. */
  readonly reachable?: boolean;
  readonly invalid: boolean;
}

/** One gate as a board refresh reports it: facts only, never the paragraph. */
export interface CoordinationBoardGateView {
  readonly planId: string;
  readonly gateId: string;
  readonly planState: CoordinationPlanState;
  readonly planRevision: number;
  /** The pending authored revision this plan will activate, when it differs. */
  readonly authoredRevision?: number;
  /** The paragraph the pending revision authored, kept separate from the effective one. */
  readonly authoredParagraph?: string;
  /** The pending revision removes this gate; the effective one still enforces it. */
  readonly pendingRemoval?: boolean;
  /** The board the guarded card lives on; stages resolve there. */
  readonly boardId?: string;
  readonly boardName?: string;
  /** The guarded card's project, resolved on its own board. */
  readonly projectId?: string;
  readonly destinationStageId: string;
  readonly destinationStageName?: string;
  readonly held: boolean;
  /** Why the retained request waits, for a held gate; absent on a future rule. */
  readonly holdReason?: string;
  /** Whether the retained request waits for a slot rather than a milestone. */
  readonly waitingForSlot?: boolean;
  readonly updatedAt?: string;
  readonly milestones: readonly CoordinationBoardMilestoneView[];
  readonly issues: readonly string[];
  /** The full paragraph; the overview index never renders it, the member detail does. */
  readonly paragraph: string;
  /** Every release committed for this card and gate, with the revision that wrote it. */
  readonly releases: readonly CoordinationReleaseView[];
}

/** One actual retained request of a member card. */
export interface CoordinationBoardHeldView {
  /** Where the retained request comes from: a gated entry, a scripted result, or a planned first start. */
  readonly kind: 'entry' | 'scripted' | 'first-start';
  readonly planId: string;
  /** Absent for a planned first start whose initial stage authors no gate. */
  readonly gateId?: string;
  readonly planRevision?: number;
  readonly taskId: string;
  readonly taskTitle?: string;
  /** The board the held card lives on; origin and destination resolve there. */
  readonly boardId?: string;
  readonly boardName?: string;
  /** The held card's project, resolved on its own board. */
  readonly projectId?: string;
  /** The stage the held card actually leaves, resolved on its own board. */
  readonly originStageId?: string;
  readonly originStageName?: string;
  /** The stage the retained request would enter, resolved on the card's own board. */
  readonly destinationStageId: string;
  readonly destinationStageName?: string;
  readonly reason: string;
}

/**
 * One plan member as the board projection reports it, wherever in the Hub it lives.
 * A board lists every member of a visible plan, including one on another board, so
 * the overview never falls back to only the cards this board happens to carry.
 */
export interface CoordinationBoardMemberView {
  readonly taskId: string;
  readonly title?: string;
  /** The board the card lives on; absent when the Hub cannot resolve the card. */
  readonly boardId?: string;
  readonly boardName?: string;
  readonly projectId?: string;
  /** The stage the card currently sits in, resolved on its own board. */
  readonly stageId?: string;
  readonly stageName?: string;
  /** The member authors at least one gate in the displayed revision. */
  readonly gated?: boolean;
  /** The member actually retains a request right now. */
  readonly held?: boolean;
  /** Woken in the current activation and still in the stage it was woken in. */
  readonly woken?: boolean;
  readonly wokenAt?: string;
  /** Woken and has not left the stage it was woken in: the wake was not acted on yet. */
  readonly notMoved?: boolean;
  /** The entry the plan holds in this member's stage, and why. */
  readonly heldEntry?: { readonly reason: 'waiting-for-milestone' | 'waiting-for-slot'; readonly since: string };
  /** Finished in its plan. */
  readonly finished?: boolean;
  readonly finishedAt?: string;
  /** An initial-stage member queued for the next free slot. */
  readonly waitingForSlot?: boolean;
}

/** One plan summary for the planning drawer's overview. */
export interface CoordinationBoardPlanView {
  readonly id: string;
  readonly ownerTaskId: string;
  readonly ownerTitle?: string;
  readonly state: CoordinationPlanState;
  readonly revision: number;
  readonly activeRevision?: number;
  readonly members: number;
  /** Every member card, so the overview can list one that authors no gate yet. */
  readonly memberIds?: readonly string[];
  /** Every member with its compact Hub metadata, including members on other boards. */
  readonly memberViews?: readonly CoordinationBoardMemberView[];
  readonly held: number;
  readonly issues: number;
  readonly holds: readonly CoordinationBoardHeldView[];
  /** The plan's slots in use out of its effective limit. */
  readonly slots?: CoordinationSlots;
  /** Woken members of the current activation, waiting for a slot, finished, and held counts. */
  readonly woken?: number;
  readonly waiting?: number;
  readonly finished?: number;
  readonly activation?: { readonly id: string; readonly at: string; readonly maxParallel: number };
  readonly findings: ReadonlyArray<{ readonly code: string; readonly message: string; readonly gateId?: string }>;
}

/** The bounded coordination projection one board refresh carries. */
export interface CoordinationBoardView {
  readonly plans: readonly CoordinationBoardPlanView[];
  /** Gate summaries keyed by member task id; the paragraph stays in the detail read. */
  readonly gatesByTask: Readonly<Record<string, readonly CoordinationBoardGateView[]>>;
  /** Every committed release of one card, including one whose gate no longer exists. */
  readonly releasesByTask: Readonly<Record<string, readonly CoordinationReleaseView[]>>;
}

/** One released paragraph and its delivery outcome, as the member detail reads it. */
export interface CoordinationReleaseView {
  readonly id: string;
  readonly planRevision: number;
  readonly paragraph: string;
  readonly paragraphDelivered?: 'wake' | 'entry' | 'earlier';
  readonly outcome: CoordinationReleaseOutcome;
  readonly at: string;
  readonly deliveredAt?: string;
  readonly sessionId?: string;
}

/** One gate of a member card, with the full paragraph and its release history. */
export interface CoordinationTaskGateDetail {
  readonly planId: string;
  readonly gateId: string;
  readonly planState: CoordinationPlanState;
  readonly planRevision: number;
  /** Authored pending facts of a stopped plan, kept apart from the effective ones. */
  readonly authoredRevision?: number;
  readonly authoredParagraph?: string;
  readonly pendingRemoval?: boolean;
  /** The board the guarded card lives on, and its project, resolved there. */
  readonly boardId?: string;
  readonly boardName?: string;
  readonly projectId?: string;
  readonly destinationStageId: string;
  readonly destinationStageName?: string;
  readonly paragraph: string;
  readonly held: boolean;
  readonly waitingForSlot?: boolean;
  readonly updatedAt?: string;
  readonly issues: readonly string[];
  readonly milestones: readonly CoordinationBoardMilestoneView[];
  readonly releases: readonly CoordinationReleaseView[];
}

/** The member card's Entry gates read. */
export interface CoordinationTaskDetailView {
  readonly taskId: string;
  readonly planId?: string;
  readonly planState?: CoordinationPlanState;
  readonly gates: readonly CoordinationTaskGateDetail[];
  /** Every committed release of the card, so a removed gate keeps its frozen history. */
  readonly releases: readonly CoordinationReleaseView[];
  /** Whether the card is finished in its plan. */
  readonly finished?: boolean;
}

/** One member row of the planning overview. */
export interface CoordinationPlanMemberView {
  readonly taskId: string;
  readonly title?: string;
  readonly boardName?: string;
  readonly stageName?: string;
  readonly woken?: boolean;
  /** When the member was woken, so a reader can tell how long it has not moved. */
  readonly wokenAt?: string;
  /** Since when the member has been in its current stage, read from its stage entry. */
  readonly inStageSince?: string;
  /** Woken, and still in the stage it was woken in: the wake has not been acted on. */
  readonly notMoved?: boolean;
  /** The entry the plan holds in this member's stage, and why. */
  readonly heldEntry?: { readonly reason: 'waiting-for-milestone' | 'waiting-for-slot'; readonly since: string };
  readonly finished?: boolean;
  readonly waitingForSlot?: boolean;
  readonly gates: readonly CoordinationBoardGateView[];
}

/** The planning card's full overview, with each member's gates. */
export interface CoordinationPlanDetailView extends CoordinationBoardPlanView {
  readonly membersDetail: readonly CoordinationPlanMemberView[];
}

export type { CoordinationPlanState as CoordinationPlanStateName };
