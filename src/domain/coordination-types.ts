import type {
  CoordinationGate,
  CoordinationHold,
  CoordinationPlan,
  CoordinationRelease,
  CoordinationSlots,
  CoordinationWakeSkipReason,
} from '../shared/coordination.js';

/** One validation finding: a structure that cannot be stored, or a rule Start would refuse. */
export interface CoordinationFinding {
  readonly code: string;
  readonly message: string;
  readonly gateId?: string;
  /** The member the finding is about, when it names one. */
  readonly taskId?: string;
  /** The stage the finding is about, when it names one. */
  readonly columnId?: string;
}

/** One wake-eligibility report for one member. */
export interface CoordinationWakeMember {
  readonly taskId: string;
  /** Whether this member is to be woken now in this activation. */
  readonly wakeable: boolean;
  /** Why the member is not woken; absent when wakeable or already woken. */
  readonly reason?: CoordinationWakeSkipReason;
  /** Whether a wake record for this member already exists in this activation. */
  readonly alreadyWoken: boolean;
  /** Gate identifiers whose paragraphs go with this wake, once. */
  readonly gateIds: readonly string[];
  /** The stage the member occupies right now. */
  readonly stageAtWake?: string;
  /** Whether the member already occupies an in-progress slot. */
  readonly inProgress: boolean;
  /** FIFO key: when the last milestone of its direct gate was proven, or the activation time. */
  readonly provenAt?: string;
  readonly memberOrder: number;
}

/** The wake-eligibility computation of one plan revision. */
export interface CoordinationWakeAnalysis {
  readonly planId: string;
  readonly planRevision: number;
  readonly activationId?: string;
  readonly limit: number;
  readonly inProgress: number;
  readonly reserved: number;
  readonly wakeCap: number;
  readonly slots: CoordinationSlots;
  /** Every member with its decision and reason, in member order. */
  readonly members: readonly CoordinationWakeMember[];
  /** Members to wake now. */
  readonly wakeable: readonly CoordinationWakeMember[];
  /** Members not woken, each with its reason. */
  readonly skipped: readonly CoordinationWakeMember[];
}

/** One gate a parallelism suggestion asks the planner to reconsider. */
export interface CoordinationSuggestionLink {
  readonly gateId: string;
  /** The card that waits. */
  readonly taskId: string;
  /** The card whose milestone it waits for. */
  readonly milestoneTaskId: string;
  readonly milestoneStageId: string;
  /** The change that would let the two cards overlap. */
  readonly change: string;
}

/** A question about the milestone graph; it never blocks Start and never changes validity. */
export interface CoordinationSuggestion {
  readonly code: 'limited-parallelism';
  /** The longest chain of cards that wait for each other. */
  readonly criticalPath: number;
  /** The most cards that can work at the same time under the host slot rule. */
  readonly width: number;
  readonly limit: number;
  readonly message: string;
  readonly links: readonly CoordinationSuggestionLink[];
}

/** The result of validating one plan for a read or a Start. */
export type CoordinationValidation =
  | { readonly ok: true; readonly members?: readonly CoordinationWakeMember[]; readonly assumedMaxParallel?: number; readonly suggestions?: readonly CoordinationSuggestion[] }
  | { readonly ok: false; readonly findings: readonly CoordinationFinding[]; readonly members?: readonly CoordinationWakeMember[]; readonly assumedMaxParallel?: number; readonly suggestions?: readonly CoordinationSuggestion[] };

/** The decision one authorized entry faces before placement. */
export type CoordinationDecision =
  | { readonly kind: 'none' }
  | {
    /** The entry is retained: the gate is unsatisfiable now, invalid, or waiting for Start or a slot. */
    readonly kind: 'hold';
    readonly hold: CoordinationHold;
    /** Absent when the hold is only the slot queue, with no gate governing the destination. */
    readonly gate?: CoordinationGate;
    readonly planId: string;
    readonly planRevision: number;
    readonly issues: readonly CoordinationFinding[];
  }
  | {
    /** The gate is satisfied and the plan is active: the entry may place and deliver this paragraph once. */
    readonly kind: 'release';
    readonly planId: string;
    readonly gateId: string;
    readonly planRevision: number;
    readonly paragraph: string;
    /** Where the paragraph was delivered: with the wake, with this entry, or earlier. */
    readonly paragraphDelivered: 'wake' | 'entry' | 'earlier';
    readonly gate: CoordinationGate;
  };

/** One milestone as a card read reports it. */
export interface CoordinationMilestoneView {
  readonly prerequisiteId: string;
  readonly taskId: string;
  readonly title?: string;
  readonly stageIdentity: string;
  readonly stageName?: string;
  readonly reached: boolean;
  readonly invalid: boolean;
}

/** One gate as the member card's drawer reads it. */
export interface CoordinationGateView {
  readonly planId: string;
  readonly gateId: string;
  readonly planState: CoordinationPlan['state'];
  readonly planRevision: number;
  readonly destinationStageId: string;
  readonly destinationStageName?: string;
  readonly paragraph: string;
  readonly milestones: readonly CoordinationMilestoneView[];
  readonly held: boolean;
  readonly waitingForSlot?: boolean;
  readonly issues: readonly string[];
  readonly releases: readonly CoordinationRelease[];
}

/** One plan as the planning drawer and the list tool read it. */
export interface CoordinationPlanView {
  readonly id: string;
  readonly ownerTaskId: string;
  readonly ownerTitle?: string;
  readonly boardId: string;
  readonly projectId: string;
  readonly state: CoordinationPlan['state'];
  readonly revision: number;
  readonly activeRevision?: number;
  readonly members: readonly string[];
  readonly held: number;
  readonly issues: number;
  readonly woken?: number;
  readonly waiting?: number;
  readonly finished?: number;
  readonly slots?: CoordinationSlots;
  readonly findings: readonly CoordinationFinding[];
}
