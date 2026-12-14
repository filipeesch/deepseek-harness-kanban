/**
 * The local Coordination Plan aggregate: reviewed revisions, stage-entry gates,
 * frozen releases, and the entry facts a milestone is proven by.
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
  gatesPerPlan: 200,
  prerequisitesPerGate: 20,
  paragraphLength: 4000,
  gateReasonLength: 200,
  releasesPerPlan: 100,
  entryFactsPerHub: 20_000,
  minInProgress: 1,
  maxInProgress: 20,
  defaultMaxInProgress: 6,
} as const;

/** Why a satisfied automatic-start gate is not starting right now. */
export type CoordinationAutoStartSkipReason = 'not-startable' | 'busy' | 'no-slot' | 'invalid';

/** One read-only automatic-start state a gate reports. */
export type CoordinationAutoStartGateState = 'ready-waiting' | 'auto-started';

/** The in-progress members a plan counts against its automatic-start limit. */
export interface CoordinationAutoStartSlots {
  readonly used: number;
  readonly limit: number;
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
  /** The paragraph injected into the destination entry; never executed, only delivered. */
  readonly unlockContext: string;
  /** Opt-in host automatic start when the plan is active and every milestone is proven. */
  readonly autoStart?: boolean;
}

/** The immutable rules of one activated revision. */
export interface CoordinationPlanSnapshot {
  readonly revision: number;
  readonly activatedAt: string;
  readonly members: readonly string[];
  readonly gates: readonly CoordinationGate[];
  /** The frozen maximum members in progress; absent means the effective default. */
  readonly maxInProgress?: number;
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
  /** Maximum members in progress for automatic starts; absent means the effective default. */
  maxInProgress?: number;
  members: string[];
  gates: CoordinationGate[];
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
  outcome: CoordinationReleaseOutcome;
  /** Present when the entry was admitted by an automatic start. */
  readonly origin?: 'auto-start';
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

/** Why one gated entry waits: a milestone is missing, or the plan must be started. */
export interface CoordinationHold {
  readonly planId: string;
  readonly gateId: string;
  readonly planRevision: number;
  /** The gate state the hold was evaluated against. */
  readonly planState: Exclude<CoordinationPlanState, 'draft'>;
  readonly missing: ReadonlyArray<{ readonly prerequisiteId: string; readonly taskId: string; readonly stageIdentity: string }>;
  readonly at: string;
}

/** One authored gate a caller submits to a create or patch. */
export interface CoordinationGateInput {
  readonly id?: string;
  readonly taskId: string;
  readonly columnId: string;
  readonly prerequisites?: ReadonlyArray<{ readonly taskId: string; readonly columnId: string }>;
  readonly unlockContext: string;
  readonly autoStart?: boolean;
}

/** The members and gates one patch changes atomically. */
export interface CoordinationPlanPatch {
  readonly expectedRevision: number;
  readonly maxInProgress?: number;
  readonly addMembers?: readonly string[];
  readonly removeMembers?: readonly string[];
  readonly upsertGates?: readonly CoordinationGateInput[];
  readonly removeGates?: readonly string[];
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
  /** The gate opted into automatic start. */
  readonly autoStart?: boolean;
  /** The read-only automatic-start state, when the effective plan is active and has the opt-in. */
  readonly autoStartState?: CoordinationAutoStartGateState;
  /** Why an automatic-start gate is not starting now. */
  readonly autoStartReason?: CoordinationAutoStartSkipReason;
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
  /** The plan's in-progress slots: members in progress out of the effective limit. */
  readonly slots?: CoordinationAutoStartSlots;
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
  readonly outcome: CoordinationReleaseOutcome;
  readonly origin?: 'auto-start';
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
  readonly autoStart?: boolean;
  readonly autoStartState?: CoordinationAutoStartGateState;
  readonly autoStartReason?: CoordinationAutoStartSkipReason;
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
}

/** One member row of the planning overview. */
export interface CoordinationPlanMemberView {
  readonly taskId: string;
  readonly title?: string;
  readonly boardName?: string;
  readonly stageName?: string;
  readonly gates: readonly CoordinationBoardGateView[];
}

/** The planning card's full overview, with each member's gates. */
export interface CoordinationPlanDetailView extends CoordinationBoardPlanView {
  readonly membersDetail: readonly CoordinationPlanMemberView[];
}

export type { CoordinationPlanState as CoordinationPlanStateName };