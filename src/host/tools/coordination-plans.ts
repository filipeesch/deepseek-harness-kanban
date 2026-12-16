/**
 * The Coordination Plan tools. They are the planner's Hub-state write surface:
 * drafts, reviewed revisions, validation, and activation of stage-entry gates.
 * Reads report persisted state and never mutate or dispatch.
 * @module host/tools/coordination-plans
 */
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { CoordinationGate, CoordinationGateInput, CoordinationPlan } from '../../shared/coordination.js';
import { COORDINATION_LIMITS } from '../../shared/coordination.js';
import { KanbanError, invariant } from '../../shared/errors.js';
import { planNotFound } from '../../domain/coordination-plan.js';
import type { CoordinationPlanRead, CoordinationPlans } from '../coordination.js';
import type { CoordinationMemberBlock } from '../../domain/coordination-view.js';
import { normal, text } from './support.js';

/** What the plan tools need: the host service that owns every revision write. */
export interface CoordinationPlanToolDeps {
  readonly coordinationPlans: CoordinationPlans;
  /** The task a conversation belongs to; absent refuses the card-side finish tool. */
  readonly taskOfSession?: (sessionId: string) => string | undefined;
}

/** One gate as a caller authors it. */
interface GateArgument {
  gate_id?: string;
  task_id: string;
  column_id: string;
  prerequisites?: Array<{ task_id: string; column_id: string }>;
  unlock_context: string;
}

interface CreateArguments {
  owner_task_id: string;
}

interface ListArguments { board_id?: string; project_id?: string; owner_task_id?: string }

interface GetArguments {
  plan_id: string;
  task_id?: string;
  updated_since?: string;
  /** `full` returns every gate with its paragraph; absent returns the summary. */
  include?: 'full';
}

interface PatchArguments {
  plan_id: string;
  expected_revision: number;
  add_members?: string[];
  remove_members?: string[];
  reopen_members?: string[];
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
    description: 'Gates to author, one per card and destination stage. Each gate holds that card entry until its milestones are proven and the plan is active, then delivers its paragraph into the entry once, either with the wake or with the entry. Start wakes cards; the host never moves a card because of a gate.',
    items: {
      type: 'object' as const,
      additionalProperties: false,
      properties: {
        ...(edit ? { gate_id: text('Existing gate identifier to edit.') } : {}),
        task_id: text('Member card whose entry this gate guards.', true),
        column_id: text('Destination stage identifier the gate guards on that card\'s own board.', true),
        prerequisites: PREREQUISITE_ARGUMENTS,
        unlock_context: text('Paragraph delivered once into the wake or the destination entry; at most ' + COORDINATION_LIMITS.paragraphLength + ' characters. It is context, never script input or an instruction to execute.', true),
      },
    },
  };
}

const PATCH_GATE_ARGUMENTS = gateArguments(true);
const PLAN_ID_ARGUMENT = 'Coordination plan identifier.';
const EXPECTED_REVISION_ARGUMENT = 'The reviewed plan revision, not the Hub revision. Read it with get_coordination_plan; a stale value is refused so an unreviewed change is never activated.';

/** The gate as a filtered or full read reports it. */
function gateResult(hub: CoordinationPlanRead, gate: CoordinationGate) {
  const wakes = hub.plan.lastActive?.wakes ?? [];
  const wake = [...wakes].reverse().find(value => value.taskId === gate.taskId);
  const releases = hub.releases
    .filter(release => release.taskId === gate.taskId && release.gateId === gate.id)
    .map(release => ({
      id: release.id,
      planRevision: release.planRevision,
      paragraph: release.paragraph,
      ...(release.paragraphDelivered === undefined ? {} : { paragraphDelivered: release.paragraphDelivered }),
      outcome: release.outcome,
      at: release.at,
      ...(release.deliveredAt === undefined ? {} : { deliveredAt: release.deliveredAt }),
      ...(release.sessionId === undefined ? {} : { sessionId: release.sessionId }),
    }));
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
    paragraph: gate.unlockContext,
    ...(gate.updatedAt === undefined ? {} : { updatedAt: gate.updatedAt }),
    ...(wake === undefined ? {} : {
      wake: {
        at: wake.at,
        stageAtWake: wake.stageAtWake,
        gateIdsDelivered: [...wake.gateIdsDelivered],
        confirmed: wake.confirmed,
        ...(wake.deliveredAt === undefined ? {} : { deliveredAt: wake.deliveredAt }),
        ...(wake.sessionId === undefined ? {} : { sessionId: wake.sessionId }),
      },
    }),
    releases,
  };
}

function wakeResult(wake: { taskId: string; at: string; stageAtWake: string; gateIdsDelivered: readonly string[]; confirmed: boolean; deliveredAt?: string; sessionId?: string }) {
  return {
    taskId: wake.taskId,
    at: wake.at,
    stageAtWake: wake.stageAtWake,
    gateIdsDelivered: [...wake.gateIdsDelivered],
    confirmed: wake.confirmed,
    ...(wake.deliveredAt === undefined ? {} : { deliveredAt: wake.deliveredAt }),
    ...(wake.sessionId === undefined ? {} : { sessionId: wake.sessionId }),
  };
}

/** One plan read, either whole or narrowed to the matching card and changed-since slice. */
function planReadResult(read: CoordinationPlanRead, filters: { taskId?: string; updatedSince?: string; include?: 'full' }) {
  const { plan, validation } = read;
  const filtered = filters.taskId !== undefined || filters.updatedSince !== undefined;
  // A read with neither a filter nor include: "full" is the summary: it names who is where and
  // what each card waits for, and carries no gate paragraph.
  if (!filtered && filters.include !== 'full') return planSummaryResult(read);
  let sinceMs: number | undefined;
  if (filters.updatedSince !== undefined) {
    sinceMs = Date.parse(filters.updatedSince);
    if (!Number.isFinite(sinceMs)) throw new KanbanError('INVALID_INPUT', 'updated_since must be an ISO date-time.');
  }
  const changedSince = (value: string | undefined): boolean => {
    if (sinceMs === undefined) return true;
    if (value === undefined) return false;
    return Date.parse(value) >= sinceMs;
  };
  const wakes = plan.lastActive?.wakes ?? [];
  const matchingWakes = wakes.filter(wake => (filters.taskId === undefined || wake.taskId === filters.taskId)
    && (sinceMs === undefined || Date.parse(wake.at) >= sinceMs));
  const gates = plan.gates.filter(gate => {
    if (filters.taskId !== undefined && gate.taskId !== filters.taskId) return false;
    if (sinceMs === undefined) return true;
    if (changedSince(gate.updatedAt)) return true;
    return wakes.some(wake => wake.taskId === gate.taskId && Date.parse(wake.at) >= sinceMs!);
  });
  const activation = plan.lastActive?.activation;
  return {
    planId: plan.id,
    ownerTaskId: plan.ownerTaskId,
    boardId: plan.boardId,
    projectId: plan.projectId,
    state: plan.state,
    revision: plan.revision,
    ...(plan.lastActive === undefined ? {} : { activeRevision: plan.lastActive.revision }),
    ...(activation === undefined ? {} : { activation: { id: activation.id, at: activation.at, message: activation.message, maxParallel: activation.maxParallel } }),
    members: [...plan.members],
    ...(Object.keys(plan.finished ?? {}).length === 0 ? {} : { finished: { ...plan.finished } }),
    wakes: (filtered ? matchingWakes : wakes).map(wakeResult),
    gates: gates.map(gate => gateResult(read, gate)),
    ok: validation.ok,
    findings: validation.ok ? [] : validation.findings,
    ...(validation.members === undefined ? {} : { wakeReport: wakeReportOf(validation.members) }),
  };
}

/** The wake-eligibility report, kept apart from the plan's own list of member identifiers. */
function wakeReportOf(members: NonNullable<CoordinationPlanRead['validation']['members']>) {
  return members.map(member => ({
    taskId: member.taskId,
    wakeable: member.wakeable,
    ...(member.reason === undefined ? {} : { reason: member.reason }),
    ...(member.alreadyWoken ? { alreadyWoken: true } : {}),
  }));
}

/** A line title never grows the summary past the budget. */
const SUMMARY_TITLE_LENGTH = 40;
/** The bytes the member lines may take; with the header, the counts, and the wake report a 44-member plan stays under 8 KB. */
const SUMMARY_LINES_BUDGET = 5000;

/**
 * Fit the member lines inside the budget, in member order: first as they are, then without titles,
 * and last cut to the lines that fit with the number left out. The counts and the wake report still
 * describe every member, so nothing is hidden, only abbreviated.
 */
function fitLines<T extends { title?: string }>(lines: readonly T[]): { lines: T[]; omitted: number } {
  const size = (values: readonly T[]): number => Buffer.byteLength(JSON.stringify(values));
  if (size(lines) <= SUMMARY_LINES_BUDGET) return { lines: [...lines], omitted: 0 };
  const bare = lines.map(line => { const { title: _title, ...rest } = line; return rest as T; });
  if (size(bare) <= SUMMARY_LINES_BUDGET) return { lines: bare, omitted: 0 };
  const kept: T[] = [];
  let used = 2;
  for (const line of bare) {
    const bytes = Buffer.byteLength(JSON.stringify(line)) + 1;
    if (used + bytes > SUMMARY_LINES_BUDGET) break;
    kept.push(line);
    used += bytes;
  }
  return { lines: kept, omitted: bare.length - kept.length };
}

function truncated(value: string, length: number): string {
  return value.length <= length ? value : value.slice(0, length - 1) + '\u2026';
}

/**
 * Whether one member can be woken now and, when it cannot, what it waits for: the first missing
 * milestone as a card and stage with the count of the others, or the reason the wake report gives.
 * Every line of a member that is not finished carries exactly one of `ready`, `blockedBy`, or `waitsFor`.
 * `ready` means nothing holds the card back: it can be woken now, or it was already woken. A card that waits
 * carries no `ready` key at all, which keeps a plan of dozens of waiting cards inside the summary budget.
 */
function readiness(member: NonNullable<CoordinationPlanRead['validation']['members']>[number] | undefined, block: CoordinationMemberBlock | undefined) {
  if (member?.wakeable === true || (member?.alreadyWoken === true && block === undefined && member.reason === undefined)) return { ready: true as const };
  return {
    ...(block === undefined ? {} : { blockedBy: { taskId: block.taskId, stage: block.stage }, ...(block.moreMissing === undefined ? {} : { moreMissing: block.moreMissing }) }),
    ...(member?.reason === undefined || block !== undefined ? {} : { waitsFor: member.reason }),
    // A member the wake report does not know has no reason to name; it is not shown as ready.
  };
}

/**
 * The default read: the plan header, its activation, the counts, and one line per member
 * with its stage, wake state, how long a woken member has not moved, and its open gates.
 * It carries no gate paragraph, so a plan of dozens of cards stays small.
 */
function planSummaryResult(read: CoordinationPlanRead) {
  const { plan, validation } = read;
  const activation = plan.lastActive?.activation;
  const members = read.detail?.membersDetail ?? [];
  const eligibility = new Map((validation.members ?? []).map(member => [member.taskId, member]));
  const lines = members.map(member => ({
    taskId: member.taskId,
    ...(member.title === undefined ? {} : { title: truncated(member.title, SUMMARY_TITLE_LENGTH) }),
    ...(member.stageName === undefined ? {} : { stage: member.stageName }),
    state: member.finished === true ? 'finished' as const
      : member.heldEntry !== undefined ? (member.heldEntry.reason === 'waiting-for-slot' ? 'waiting-for-slot' as const : 'waiting-for-milestone' as const)
      : member.notMoved === true ? 'woken-not-moved' as const
      : member.woken === true ? 'woken' as const
      : 'not-woken' as const,
    ...(member.wokenAt === undefined ? {} : { wokenAt: member.wokenAt }),
    ...(member.notMoved === true && member.inStageSince !== undefined ? { notMovedSince: member.wokenAt ?? member.inStageSince } : {}),
    ...(member.heldEntry === undefined ? {} : { heldSince: member.heldEntry.since }),
    // A finished member's state already says why it waits for nothing; repeating it only spends the budget.
    ...(member.finished === true ? {} : readiness(eligibility.get(member.taskId), read.blocks?.get(member.taskId))),
    ...(member.gates.some(gate => gate.held === true) ? { openGates: member.gates.filter(gate => gate.held === true).map(gate => gate.gateId) } : {}),
  }));
  const fitted = fitLines(lines);
  return {
    planId: plan.id,
    ownerTaskId: plan.ownerTaskId,
    state: plan.state,
    revision: plan.revision,
    ...(plan.lastActive === undefined ? {} : { activeRevision: plan.lastActive.revision }),
    ...(activation === undefined ? {} : { activation: { id: activation.id, at: activation.at, message: activation.message, maxParallel: activation.maxParallel } }),
    counts: {
      members: plan.members.length,
      gates: plan.gates.length,
      woken: lines.filter(line => line.state !== 'not-woken' && line.state !== 'finished').length,
      notMoved: lines.filter(line => line.state === 'woken-not-moved').length,
      waiting: lines.filter(line => line.state === 'waiting-for-slot' || line.state === 'waiting-for-milestone').length,
      finished: lines.filter(line => line.state === 'finished').length,
      ...(read.detail?.slots === undefined ? {} : { slots: read.detail.slots }),
    },
    members: [...plan.members],
    memberLines: fitted.lines,
    ...(fitted.omitted === 0 ? {} : { memberLinesOmitted: fitted.omitted }),
    ok: validation.ok,
    findings: validation.ok ? [] : validation.findings,
    ...(validation.members === undefined ? {} : { wakeReport: wakeReportOf(validation.members) }),
  };
}

/** The one plan a write names, proven to exist before any domain call. */
function planExists(deps: CoordinationPlanToolDeps, planId: string): boolean {
  return deps.coordinationPlans.get(planId) !== undefined;
}

export function coordinationPlanTools(deps: CoordinationPlanToolDeps): ToolDefinition[] {
  return [
    normal('create_coordination_plan', 'Create one inert Coordination Plan draft owned by a planning card. Only the project planner holds this surface. Use it when the person asked for a reviewed plan of stage-entry gates. Creating never moves a card, starts execution, or delivers context; Start is a separate explicit step. The plan starts empty; author members and gates with patch_coordination_plan. The plan is the deterministic dispatcher: write, for every card, what it must do in each stage it can reach, so no later message from you is needed. A plan spans the whole Hub: the owner and every member are cards of this Hub, on any board or project, and each stage resolves on the board of the card it names.', {
      owner_task_id: text('The planning card that owns this plan. It may live on any board of this Hub.', true),
    }, async args => {
      const input = args as CreateArguments;
      const plan = await deps.coordinationPlans.create({ ownerTaskId: input.owner_task_id });
      return { planId: plan.id, state: plan.state, revision: plan.revision };
    }),
    normal('list_coordination_plans', 'List Coordination Plans with their state, authored revision, last active revision, membership, held count, issue count, slot counts, and validation findings. Reads persisted Hub state; it never mutates a plan or dispatches an entry. Narrow the list with board_id, project_id, or owner_task_id.', {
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
    normal('get_coordination_plan', 'Read one Coordination Plan. By default it returns a summary: the header, the activation with its limit and message, the counts, the member identifiers in members, one memberLines entry per card with its stage and state (not-woken, woken, woken-not-moved with since when, waiting-for-milestone, waiting-for-slot, finished), whether the card can be woken now in ready, and for a card that cannot, the first milestone it still needs as a card and stage in blockedBy with the count of the others in moreMissing, or the reason in waitsFor, and the wake eligibility report apart in wakeReport; it carries no gate paragraph. Pass include "full" for every gate with the paragraph it delivers, the form a patch is authored against, or task_id and/or updated_since for only the matching gates with their wake and release state. A woken-not-moved card has not acted on its wake: write to it with send_task_message. Reads persisted state; it never mutates the plan, moves a card, or dispatches an entry.', {
      plan_id: text(PLAN_ID_ARGUMENT, true),
      task_id: text('Optional member card ID. Returns only that card\'s gates.'),
      updated_since: text('Optional ISO date-time. Returns only gates authored or woken at or after that moment.'),
      include: { type: 'string' as const, enum: ['full'], description: 'Pass "full" to return every gate with its paragraph, the form a patch is authored against. Omit it for the summary.' },
    }, async args => {
      const input = args as GetArguments;
      const read = await deps.coordinationPlans.read(input.plan_id);
      if (read === undefined) throw planNotFound(input.plan_id);
      return planReadResult(read, {
        ...(input.task_id === undefined ? {} : { taskId: input.task_id }),
        ...(input.updated_since === undefined ? {} : { updatedSince: input.updated_since }),
        ...(input.include === undefined ? {} : { include: input.include }),
      });
    }, true),
    normal('validate_coordination_plan', 'Validate one Coordination Plan without changing it, in every state, exactly as the next Start would judge it. An active plan is judged as the Start that follows a Stop, with the members already woken. The result carries structural findings such as a deleted card or stage, activation findings such as a deadlock the workflow routes cannot resolve, a missing context named by card and stage, the wake eligibility of every member with a reason per member that cannot be woken, and the parallelism limit it assumed. Start is refused while a finding is open, so validate before you ask for approval to start, and pass the same max_parallel you will pass to Start. suggestions is a separate list of questions about parallelism: it never blocks Start and never changes ok. Treat each suggestion as a question to answer with the person, because the host cannot know whether a dependency is real; it names at most three gates to reconsider. Reads persisted state and never starts the plan.', {
      plan_id: text(PLAN_ID_ARGUMENT, true),
      max_parallel: { type: 'integer' as const, description: 'The parallelism limit to assume, from ' + COORDINATION_LIMITS.minParallel + ' to ' + COORDINATION_LIMITS.maxParallel + '. Defaults to the limit frozen with the activation of an active plan, and to ' + COORDINATION_LIMITS.defaultMaxParallel + ' otherwise. Pass the value you will give to Start.' },
    }, async args => {
      const input = args as { plan_id: string; max_parallel?: number };
      const planId = input.plan_id;
      const validation = await deps.coordinationPlans.validate(planId, { suggestions: true, ...(input.max_parallel === undefined ? {} : { maxParallel: input.max_parallel }) });
      if (validation === undefined) throw planNotFound(planId);
      return {
        planId,
        ok: validation.ok,
        findings: validation.ok ? [] : validation.findings,
        ...(validation.assumedMaxParallel === undefined ? {} : { assumedMaxParallel: validation.assumedMaxParallel }),
        ...(validation.suggestions === undefined || validation.suggestions.length === 0 ? {} : { suggestions: validation.suggestions }),
        ...(validation.members === undefined ? {} : {
          members: validation.members.map(member => ({
            taskId: member.taskId,
            wakeable: member.wakeable,
            ...(member.reason === undefined ? {} : { reason: member.reason }),
            ...(member.alreadyWoken ? { alreadyWoken: true } : {}),
          })),
        }),
      };
    }, true),
    normal('patch_coordination_plan', 'Apply one atomic batch of membership, gate, and reopen changes to a plan. Only the project planner holds this surface. A draft or stopped plan accepts every edit as one new authored revision. An active plan accepts only edits to its not-yet-started part: a gate with no committed release and no pending transition toward its destination, a member not in progress and not woken in this activation, and reopen of a finished member; a patch that touches a started part is refused with the offending identifier and changes nothing. Each gate context is one short sentence of at most ' + COORDINATION_LIMITS.paragraphLength + ' characters, written as the action the card must take when it reaches that stage, for example "start now" or "merge the work in flight of card X, then continue"; the host delivers it once, with the wake or with the released entry, never as an instruction it executes. A gate with no milestones is released at once and only carries its context. expected_revision guards the reviewed revision. The receipt lists only the identifiers it added, edited, removed, or reopened and the new revision, never the plan body.', {
      plan_id: text(PLAN_ID_ARGUMENT, true),
      expected_revision: { type: 'integer' as const, description: EXPECTED_REVISION_ARGUMENT, required: true as const },
      add_members: { type: 'array' as const, items: { type: 'string' as const }, description: 'Cards to add to the plan. Every card must belong to this Hub; boards and projects may differ.' },
      remove_members: { type: 'array' as const, items: { type: 'string' as const }, description: 'Cards to remove. Removing a member also removes the gates guarding its entries.' },
      reopen_members: { type: 'array' as const, items: { type: 'string' as const }, description: 'Finished members to make wakeable again. Only the planner can reopen a member.' },
      upsert_gates: PATCH_GATE_ARGUMENTS,
      remove_gates: { type: 'array' as const, items: { type: 'string' as const }, description: 'Gate identifiers to remove from the plan.' },
    }, async args => {
      const input = args as PatchArguments;
      if (!planExists(deps, input.plan_id)) throw planNotFound(input.plan_id);
      const result = await deps.coordinationPlans.patch(input.plan_id, {
        expectedRevision: input.expected_revision,
        ...(input.add_members === undefined ? {} : { addMembers: input.add_members }),
        ...(input.remove_members === undefined ? {} : { removeMembers: input.remove_members }),
        ...(input.reopen_members === undefined ? {} : { reopenMembers: input.reopen_members }),
        ...(input.upsert_gates === undefined ? {} : { upsertGates: input.upsert_gates.map(gateInput) }),
        ...(input.remove_gates === undefined ? {} : { removeGates: input.remove_gates }),
      });
      const changed = result.changed;
      return {
        planId: result.plan.id,
        revision: result.plan.revision,
        ...(changed.addedMembers.length === 0 ? {} : { addedMembers: [...changed.addedMembers] }),
        ...(changed.removedMembers.length === 0 ? {} : { removedMembers: [...changed.removedMembers] }),
        ...(changed.addedGates.length === 0 ? {} : { addedGates: [...changed.addedGates] }),
        ...(changed.editedGates.length === 0 ? {} : { editedGates: [...changed.editedGates] }),
        ...(changed.removedGates.length === 0 ? {} : { removedGates: [...changed.removedGates] }),
        ...(changed.reopenedMembers.length === 0 ? {} : { reopenedMembers: [...changed.reopenedMembers] }),
      };
    }),
    normal('start_coordination_plan', 'Activate exactly the reviewed Coordination Plan revision and wake every free member with the start message, plus the gate context of the stage that member is woken in, once. The start message is one short general line of at most ' + COORDINATION_LIMITS.startMessageLength + ' characters, such as "start your work" or "resume your work"; never put a card-specific action in it, because that belongs in that card\'s gate context. A member already woken by this plan is not woken again by a later Start, so stopping and starting again changes the limit and message without sending anything to cards already working. Only the project planner holds this surface, and the caller must already have the person\'s explicit request to start that revision: a matching expected_revision is a review guard, not proof of consent. The host never moves a card because of Start; the woken card declares its own transition, which its gate and the parallelism limit govern. Start refuses an already active plan, a plan with blocking validation findings (including a missing gate context), and a plan with nobody to wake and nobody already woken. The start message is frozen with the activation and reused for later wakes in the same activation. The receipt lists only the woken members with identifier, title, and current stage.', {
      plan_id: text(PLAN_ID_ARGUMENT, true),
      expected_revision: { type: 'integer' as const, description: EXPECTED_REVISION_ARGUMENT, required: true as const },
      message: text('General Start message sent to every woken member in this activation, for example "start your work" or "resume your work"; at most ' + COORDINATION_LIMITS.startMessageLength + ' characters. Never put a card-specific action here: write it as the gate context of the stage that card is woken in.', true),
      max_parallel: { type: 'integer' as const, description: 'Parallelism limit frozen with the activation, an integer from ' + COORDINATION_LIMITS.minParallel + ' to ' + COORDINATION_LIMITS.maxParallel + '. Defaults to ' + COORDINATION_LIMITS.defaultMaxParallel + '.' },
    }, async args => {
      const input = args as { plan_id: string; expected_revision: number; message: string; max_parallel?: number };
      if (!planExists(deps, input.plan_id)) throw planNotFound(input.plan_id);
      const result = await deps.coordinationPlans.start(input.plan_id, {
        expectedRevision: input.expected_revision,
        message: input.message,
        ...(input.max_parallel === undefined ? {} : { maxParallel: input.max_parallel }),
      });
      return { planId: result.plan.id, woken: result.woken };
    }),
    normal('stop_coordination_plan', 'Stop an active Coordination Plan. Only the project planner holds this surface. Stop bars new wakes and releases and moves, interrupts, or undoes no already admitted member; the last active rules keep governing existing holds until Start again. With halt_in_flight, Stop delivers its message once to every member that occupies a slot, never to a member whose entry is held or that waits for a milestone, without interrupting a running turn, and returns only those members with identifier, title, and stage; without it no message is sent. A stopped plan can be patched for a later Start.', {
      plan_id: text(PLAN_ID_ARGUMENT, true),
      halt_in_flight: { type: 'boolean' as const, description: 'Send the halt message to every member of the plan that occupies a slot.' },
      message: text('Halt message delivered once to each member that occupies a slot when halt_in_flight is true; at most ' + COORDINATION_LIMITS.messageLength + ' characters.'),
    }, async args => {
      const input = args as { plan_id: string; halt_in_flight?: boolean; message?: string };
      if (!planExists(deps, input.plan_id)) throw planNotFound(input.plan_id);
      const result = await deps.coordinationPlans.stop(input.plan_id, {
        ...(input.halt_in_flight === undefined ? {} : { haltInFlight: input.halt_in_flight }),
        ...(input.message === undefined ? {} : { message: input.message }),
      });
      return { planId: result.plan.id, halted: result.halted };
    }),
    normal('mark_coordination_work_done', 'Declare that this card\'s work in its Coordination Plan is finished. Call it only when a stage instruction, an explicit request of another card, or the person asks. The card is no longer woken, receives no Start or Stop message, holds no slot, and only the planner can reopen it. Its stage and the milestones it proved are unchanged. The call is idempotent and takes no task_id: it always addresses the card of the calling conversation.', {}, async (args, exec) => {
      const context = exec as ToolRunContext;
      invariant(context.agent !== undefined, 'MISSING_SESSION', 'Declaring plan work finished requires an owning task conversation.');
      const taskId = deps.taskOfSession?.(String(context.agent.id));
      invariant(taskId !== undefined, 'MISSING_TASK_CONTEXT', 'This conversation does not belong to a task card, so it has no Coordination Plan work to finish.');
      const result = await deps.coordinationPlans.finish(taskId);
      return {
        planId: result.planId,
        taskId: result.taskId,
        finishedAt: result.finishedAt,
        ...(result.plans.length <= 1 ? {} : { plans: [...result.plans] }),
      };
    }),
  ];
}

/** The gate input one authored gate maps to, with snake_case arguments. */
function gateInput(gate: GateArgument): CoordinationGateInput {
  return {
    ...(gate.gate_id === undefined ? {} : { id: gate.gate_id }),
    taskId: gate.task_id,
    columnId: gate.column_id,
    ...(gate.prerequisites === undefined ? {} : { prerequisites: gate.prerequisites.map(value => ({ taskId: value.task_id, columnId: value.column_id })) }),
    unlockContext: gate.unlock_context,
  };
}
