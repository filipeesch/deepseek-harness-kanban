import type {
  CoordinationGate,
  CoordinationHold,
  CoordinationPlan,
  CoordinationRelease,
} from '../shared/coordination.js';

/** One validation finding: a structure that cannot be stored, or a rule Start would refuse. */
export interface CoordinationFinding {
  readonly code: string;
  readonly message: string;
  readonly gateId?: string;
}

/** The result of validating one plan for a read or a Start. */
export type CoordinationValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly findings: readonly CoordinationFinding[] };

/** The decision one authorized entry faces before placement. */
export type CoordinationDecision =
  | { readonly kind: 'none' }
  | {
    /** The entry is retained: the gate is unsatisfiable now, invalid, or waiting for Start. */
    readonly kind: 'hold';
    readonly hold: CoordinationHold;
    readonly gate: CoordinationGate;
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
  readonly findings: readonly CoordinationFinding[];
}
