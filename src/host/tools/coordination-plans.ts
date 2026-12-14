/**
 * The Coordination Plan tools. They are the planner's Hub-state write surface:
 * drafts, reviewed revisions, validation, and activation of stage-entry gates.
 * Reads report persisted state and never mutate or dispatch.
 * @module host/tools/coordination-plans
 */
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { CoordinationGate, CoordinationGateInput, CoordinationPlan } from '../../shared/coordination.js';
import { COORDINATION_LIMITS } from '../../shared/coordination.js';
import { planNotFound } from '../../domain/coordination-plan.js';
import type { CoordinationPlans } from '../coordination.js';
import { normal, text } from './support.js';

/** What the plan tools need: the host service that owns every revision write. */
export interface CoordinationPlanToolDeps {
  readonly coordinationPlans: CoordinationPlans;
}

/** One gate as a caller authors it. */
interface GateArgument {
  gate_id?: string;
  task_id: string;
  column_id: string;
  prerequisites?: Array<{ task_id: string; column_id: string }>;
  unlock_context: string;
  auto_start?: boolean;
}

interface CreateArguments {
  owner_task_id: string;
  max_in_progress?: number;
  members?: string[];
  gates?: GateArgument[];
}

interface ListArguments { board_id?: string; project_id?: string; owner_task_id?: string }

interface PatchArguments {
  plan_id: string;
  expected_revision: number;
  max_in_progress?: number;
  add_members?: string[];
  remove_members?: string[];
  upsert_gates?: GateArgument[];
  remove_gates?: string[];
}

const PREREQUISITE_ARGUMENTS = {
  type: 'array' as const,
  description: 'Milestones that must be proven before the entry: a card and the stable stage it must reach. An empty list is a reviewed unconditional gate.',
  items: {
    type: 'object' as const,
    additionalProperties: false,
    properties: {
      task_id: text('Card that must reach the milestone stage.', true),
      column_id: text('Milestone stage identifier on that milestone card\'s own board.', true),
    },
  },
};

/** The gate authoring schema; an edit names the stable gate it replaces. */
function gateArguments(edit: boolean) {
  return {
    type: 'array' as const,
    description: 'Gates to author, one per card and destination stage. Each gate holds that card entry until its milestones are proven and the plan is active, then delivers its paragraph into the destination entry. With auto_start on, Start of the reviewed revision authorizes the host to admit that configured route automatically once every milestone is proven.',
    items: {
      type: 'object' as const,
      additionalProperties: false,
      properties: {
        ...(edit ? { gate_id: text('Existing gate identifier to edit. An edited gate keeps its card, destination stage, and milestones.') } : {}),
        task_id: text('Member card whose entry this gate guards.', true),
        column_id: text('Destination stage identifier the gate guards on that card\'s own board.', true),
        prerequisites: PREREQUISITE_ARGUMENTS,
        unlock_context: text('Paragraph delivered once into the destination entry; at most ' + COORDINATION_LIMITS.paragraphLength + ' characters. It is context, never script input or an instruction to execute.', true),
        auto_start: { type: 'boolean' as const, description: 'Opt-in automatic start: while the plan is active and every milestone is proven, the host admits the already configured route to this destination without auto mode or a source turn. Defaults to off; a gate without it only guards.' },
      },
    },
  };
}

const CREATE_GATE_ARGUMENTS = gateArguments(false);
const PATCH_GATE_ARGUMENTS = gateArguments(true);

const PLAN_ID_ARGUMENT = 'Coordination plan identifier.';
const EXPECTED_REVISION_ARGUMENT = 'The reviewed plan revision, not the Hub revision. Read it with get_coordination_plan; a stale value is refused so an unreviewed change is never activated.';

/** One gate as a tool result reports it. */
function gateResult(gate: CoordinationGate) {
  return {
    id: gate.id,
    taskId: gate.taskId,
    columnId: gate.stage.columnId,
    stageIdentity: gate.stage.stageIdentity,
    prerequisites: gate.prerequisites.map(value => ({
      id: value.id,
      taskId: value.taskId,
      columnId: value.stage.columnId,
      stageIdentity: value.stage.stageIdentity,
    })),
    unlockContext: gate.unlockContext,
    ...(gate.autoStart === undefined ? {} : { autoStart: gate.autoStart }),
  };
}

/** One plan as a write receipt or a read reports it. */
function planResult(plan: CoordinationPlan) {
  return {
    planId: plan.id,
    ownerTaskId: plan.ownerTaskId,
    boardId: plan.boardId,
    projectId: plan.projectId,
    state: plan.state,
    revision: plan.revision,
    ...(plan.lastActive === undefined ? {} : { activeRevision: plan.lastActive.revision }),
    ...(plan.maxInProgress === undefined ? {} : { maxInProgress: plan.maxInProgress }),
    members: [...plan.members],
    gates: plan.gates.map(gateResult),
  };
}

/** One plan with the validation that would decide its activation. */
function validatedPlan(plan: CoordinationPlan, validation: { ok: boolean; findings?: readonly { code: string; message: string; gateId?: string }[] }) {
  return { ...planResult(plan), ok: validation.ok, findings: validation.ok ? [] : validation.findings ?? [] };
}

/** The gate input one authored gate maps to, with snake_case arguments. */
function gateInput(gate: GateArgument): CoordinationGateInput {
  return {
    ...(gate.gate_id === undefined ? {} : { id: gate.gate_id }),
    taskId: gate.task_id,
    columnId: gate.column_id,
    ...(gate.prerequisites === undefined ? {} : { prerequisites: gate.prerequisites.map(value => ({ taskId: value.task_id, columnId: value.column_id })) }),
    unlockContext: gate.unlock_context,
    ...(gate.auto_start === undefined ? {} : { autoStart: gate.auto_start }),
  };
}

/** The one plan a write names, proven to exist before any domain call. */
function planExists(deps: CoordinationPlanToolDeps, planId: string): boolean {
  return deps.coordinationPlans.get(planId) !== undefined;
}

export function coordinationPlanTools(deps: CoordinationPlanToolDeps): ToolDefinition[] {
  return [
    normal('create_coordination_plan', 'Create one inert Coordination Plan draft owned by a planning card. Only the project planner holds this surface. Use it when the person asked for a reviewed plan of stage-entry gates. Creating never moves a card, starts execution, or delivers context; Start is a separate explicit step. A plan spans the whole Hub: the owner and every member are cards of this Hub, on any board or project, and each stage resolves on the board of the card it names, including homonymous stage identifiers. Cross-Hub references are impossible because the plan is Hub state. members are the planned cards; each gate also makes its own card a member. max_in_progress bounds automatic starts (1 to 20, default 6) and counts every member in progress.', {
      owner_task_id: text('The planning card that owns this plan. It may live on any board of this Hub.', true),
      max_in_progress: { type: 'integer' as const, description: 'Maximum members in progress for automatic starts, an integer from ' + COORDINATION_LIMITS.minInProgress + ' to ' + COORDINATION_LIMITS.maxInProgress + '. Absent uses the default ' + COORDINATION_LIMITS.defaultMaxInProgress + '.' },
      members: { type: 'array' as const, items: { type: 'string' as const }, description: 'Cards the plan coordinates. Every gate card joins them; an unknown card refuses the whole write.' },
      gates: CREATE_GATE_ARGUMENTS,
    }, async args => {
      const input = args as CreateArguments;
      const plan = await deps.coordinationPlans.create({
        ownerTaskId: input.owner_task_id,
        ...(input.max_in_progress === undefined ? {} : { maxInProgress: input.max_in_progress }),
        ...(input.members === undefined ? {} : { members: input.members }),
        ...(input.gates === undefined ? {} : { gates: input.gates.map(gateInput) }),
      });
      return planResult(plan);
    }),
    normal('list_coordination_plans', 'List Coordination Plans with their state, authored revision, last active revision, membership, held count, issue count, and validation findings. Reads persisted Hub state; it never mutates a plan or dispatches an entry. Narrow the list with board_id, project_id, or owner_task_id.', {
      board_id: text('Board ID. Lists only plans of that board.'),
      project_id: text('Registered project ID. Lists only plans of that project.'),
      owner_task_id: text('Planning card ID. Lists only the plan that card owns.'),
    }, async args => {
      const input = args as ListArguments;
      return deps.coordinationPlans.list({
        ...(input.board_id === undefined ? {} : { boardId: input.board_id }),
        ...(input.project_id === undefined ? {} : { projectId: input.project_id }),
        ...(input.owner_task_id === undefined ? {} : { ownerTaskId: input.owner_task_id }),
      });
    }, true),
    normal('get_coordination_plan', 'Read one Coordination Plan: its state, authored revision, last active revision, members, gates with their milestones and paragraphs, and the findings validation reports. Reads persisted state; it never mutates the plan, moves a card, or dispatches an entry.', {
      plan_id: text(PLAN_ID_ARGUMENT, true),
    }, async args => {
      const read = deps.coordinationPlans.get((args as { plan_id: string }).plan_id);
      if (read === undefined) throw planNotFound((args as { plan_id: string }).plan_id);
      return validatedPlan(read.plan, read.validation);
    }, true),
    normal('validate_coordination_plan', 'Validate one Coordination Plan without changing it: structural findings such as a deleted card or stage, and activation findings such as a deadlock the workflow routes cannot resolve. Reads persisted state and never starts the plan.', {
      plan_id: text(PLAN_ID_ARGUMENT, true),
    }, async args => {
      const planId = (args as { plan_id: string }).plan_id;
      const validation = deps.coordinationPlans.validate(planId);
      if (validation === undefined) throw planNotFound(planId);
      return { planId, ok: validation.ok, findings: validation.ok ? [] : validation.findings };
    }, true),
    normal('patch_coordination_plan', 'Apply one atomic batch of membership, gate, and limit changes to a draft or stopped plan. Only the project planner holds this surface; an active plan refuses edits, so stop it first. expected_revision guards the reviewed revision: any accepted patch writes the next authored revision, and a stale value is refused. An edited gate may change only its unlock_context and auto_start opt-in; remove it and author a new gate to retarget its card, destination, or milestones. max_in_progress changes the plan limit (1 to 20). Every change applies together or nothing does. It never moves a card, starts execution, or delivers context; Start of the exact revision authorizes automatic starts.', {
      plan_id: text(PLAN_ID_ARGUMENT, true),
      expected_revision: { type: 'integer' as const, description: EXPECTED_REVISION_ARGUMENT, required: true as const },
      max_in_progress: { type: 'integer' as const, description: 'New maximum members in progress for automatic starts, an integer from ' + COORDINATION_LIMITS.minInProgress + ' to ' + COORDINATION_LIMITS.maxInProgress + '.' },
      add_members: { type: 'array' as const, items: { type: 'string' as const }, description: 'Cards to add to the plan. Every card must belong to this Hub; boards and projects may differ.' },
      remove_members: { type: 'array' as const, items: { type: 'string' as const }, description: 'Cards to remove. Removing a member also removes the gates guarding its entries.' },
      upsert_gates: PATCH_GATE_ARGUMENTS,
      remove_gates: { type: 'array' as const, items: { type: 'string' as const }, description: 'Gate identifiers to remove from the plan.' },
    }, async args => {
      const input = args as PatchArguments;
      if (!planExists(deps, input.plan_id)) throw planNotFound(input.plan_id);
      const plan = await deps.coordinationPlans.patch(input.plan_id, {
        expectedRevision: input.expected_revision,
        ...(input.max_in_progress === undefined ? {} : { maxInProgress: input.max_in_progress }),
        ...(input.add_members === undefined ? {} : { addMembers: input.add_members }),
        ...(input.remove_members === undefined ? {} : { removeMembers: input.remove_members }),
        ...(input.upsert_gates === undefined ? {} : { upsertGates: input.upsert_gates.map(gateInput) }),
        ...(input.remove_gates === undefined ? {} : { removeGates: input.remove_gates }),
      });
      return planResult(plan);
    }),
    normal('start_coordination_plan', 'Activate exactly the reviewed Coordination Plan revision. Only the project planner holds this surface, and the caller must already have the person\'s explicit request to start that revision: a matching number is a review guard, not proof of consent. expected_revision is required and must match the current authored revision; validation runs again and a plan that cannot start is refused. Repeating Start on the active revision is a no-op. Start authorizes the automatic starts of the gates marked auto_start in that revision; a gate without auto_start still only guards entries that are already authorized.', {
      plan_id: text(PLAN_ID_ARGUMENT, true),
      expected_revision: { type: 'integer' as const, description: EXPECTED_REVISION_ARGUMENT, required: true as const },
    }, async args => {
      const input = args as { plan_id: string; expected_revision: number };
      if (!planExists(deps, input.plan_id)) throw planNotFound(input.plan_id);
      return planResult(await deps.coordinationPlans.start(input.plan_id, input.expected_revision));
    }),
    normal('stop_coordination_plan', 'Stop an active Coordination Plan. Only the project planner holds this surface. Stop starts nothing new and moves, interrupts, or undoes no already admitted member; an admitted release keeps its delivery, a request not yet committed stays held even when its milestones are met, and the last active rules keep governing existing holds until Start again. A stopped plan keeps its last active revision and can be patched for a later Start.', {
      plan_id: text(PLAN_ID_ARGUMENT, true),
    }, async args => {
      const planId = (args as { plan_id: string }).plan_id;
      if (!planExists(deps, planId)) throw planNotFound(planId);
      return planResult(await deps.coordinationPlans.stop(planId));
    }),
  ];
}
