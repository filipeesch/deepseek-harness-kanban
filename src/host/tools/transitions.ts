import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { LocatedTask, LocatedTaskView } from '../hub-repository.js';
import { defaultDestination, transitionTargets } from '../../domain/transitions.js';
import { recordedTransition, staleTransitionMessage } from '../../domain/transition-route.js';
import { AGENT_TRANSITION_REASON_LIMIT, normalizeTransitionReason } from '../../domain/transition-reason.js';
import { routingOwner as routingOwnerOf, routingPolicy } from '../../domain/stage-kind.js';
import { stageReference } from '../../domain/stage-orientation.js';
import { currentStageIdentity, effectiveCoordinationRules, governingCoordinationGate } from '../../domain/coordination-plan.js';
import type { Column } from '../../shared/types.js';
import { invariant } from '../../shared/errors.js';
import { flag, normal, text } from './support.js';
import { requireOwnTask, requireTask, requireTaskView, type TaskScopeSource, type ToolArgs } from './scope.js';

/** The routing write one task accepts: a configured target with its reason and values, or a clear. */
export interface TransitionWrite { columnId?: string; reason?: string; parameters?: Record<string, string> }

/**
 * The narrow surface the transition tools need: the task lookup plus the one
 * write. The module never reaches the board repository, the command lane, or the
 * snapshot, so these tool rules are testable against the port alone.
 */
export interface TaskRoutingPort extends TaskScopeSource {
  recordTransition(taskId: string, write: TransitionWrite): Promise<LocatedTask>;
  recordExceptionalTransition?(taskId: string, write: TransitionWrite & { columnId: string }, sessionId: string): Promise<LocatedTask>;
  exceptionalTransitionArmed?(taskId: string, exceptionId: string): boolean;
}

/** What a stage is and what it owns: its kind and, when authored, its responsibility. */
function described(column: Column) {
  const { kind, responsibility } = stageReference(column);
  return { kind, ...(responsibility === undefined ? {} : { responsibility }) };
}

/**
 * The coordination hold one retained request carries, with its missing milestones
 * resolved to the card titles and stage names the person reads. It is a real held
 * request, never a future rule, and it is told apart from a missing workflow route.
 */
function coordinationHoldView(located: LocatedTaskView) {
  // A held entry is the live form of a hold: the card already sits in the destination.
  // A request retained at its source before the upgrade is still reported the same way.
  const hold = located.task.heldEntry?.hold ?? located.task.pendingTransition?.coordination;
  if (hold === undefined) return undefined;
  const plan = (located.hub.coordination?.plans ?? []).find(value => value.id === hold.planId);
  const gate = plan === undefined ? undefined : effectiveCoordinationRules(plan)?.gates.find(value => value.id === hold.gateId);
  const destination = gate === undefined
    ? undefined
    : located.board.workflow.columns.find(column => currentStageIdentity(located.board, column.id) === gate.stage.stageIdentity);
  return {
    gateId: hold.gateId,
    planId: hold.planId,
    planRevision: hold.planRevision,
    planState: hold.planState,
    ...(destination === undefined ? {} : { destinationStageId: destination.id, destinationStageName: destination.name }),
    missing: hold.missing.map(entry => {
      const task = located.hub.tasks.find(value => value.id === entry.taskId);
      const column = located.board.workflow.columns.find(value => currentStageIdentity(located.board, value.id) === entry.stageIdentity);
      return {
        taskId: entry.taskId,
        ...(task === undefined ? {} : { taskTitle: task.title }),
        stageIdentity: entry.stageIdentity,
        ...(column === undefined ? {} : { stageId: column.id, stageName: column.name }),
      };
    }),
  };
}

/**
 * The gate a declared destination targets: held by a real retained request, or a
 * future rule that would hold the entry when it is attempted. The declaration
 * itself never moves the card or delivers the paragraph.
 */
function coordinationGateView(located: LocatedTask, destinationId?: string) {
  if (destinationId === undefined) return undefined;
  const governing = governingCoordinationGate(located.hub, located.board, located.task.id, destinationId);
  if (governing === undefined) return undefined;
  const destination = located.board.workflow.columns.find(column => column.id === destinationId);
  return {
    status: (located.task.heldEntry?.hold.gateId ?? located.task.pendingTransition?.coordination?.gateId) === governing.gate.id ? 'held' as const : 'future' as const,
    // The card moves to the destination at once; the plan holds only its instruction and context.
    entry: 'held-in-destination' as const,
    gateId: governing.gate.id,
    planId: governing.plan.id,
    planRevision: governing.revision,
    planState: governing.plan.state,
    destinationStageId: destinationId,
    ...(destination === undefined ? {} : { destinationStageName: destination.name }),
  };
}

/** Add the gate receipt to a routing view without changing the routing itself. */
function withCoordinationGate<T extends object>(view: T, located: LocatedTask, destinationId?: string): T | (T & { coordinationGate: NonNullable<ReturnType<typeof coordinationGateView>> }) {
  const coordinationGate = coordinationGateView(located, destinationId);
  return coordinationGate === undefined ? view : { ...view, coordinationGate };
}

/** One task's routing view: its stage, its configured targets, and its declaration. */
function transitionView(located: LocatedTaskView, destinationId?: string, port?: TaskRoutingPort) {
  const { task, board, hubId } = located;
  const source = board.workflow.columns.find(column => column.id === task.columnId);
  const recorded = task.recordedTransition;
  const resolution = recordedTransition(board.workflow, task);
  const fallback = defaultDestination(board.workflow, task.columnId);
  const destination = destinationId === undefined ? undefined : board.workflow.columns.find(column => column.id === destinationId);
  invariant(destinationId === undefined || destination !== undefined, 'INVALID_TARGET', 'The requested destination does not exist in this task’s board.');
  const decision = source?.decision;
  // A stage that owns its routing reports who owns it, so a reader never mistakes
  // authored destinations for targets it may declare.
  const routingOwner = routingOwnerOf(source);
  const declarable = source?.allowedTransitions !== undefined;
  const coordination = coordinationHoldView(located);
  return {
    routingOwner,
    ...(coordination === undefined ? {} : { coordination }),
    ...(source === undefined ? {} : { routePolicy: routingPolicy(source) }),
    declarable,
    ...(decision === undefined ? {} : { decision: { question: decision.question, answeredBy: 'person', options: decision.options.map(option => ({ id: option.id, title: option.title, to: option.to })) } }),
    ...(destination === undefined ? {} : { requestedDestination: { columnId: destination.id, name: destination.name, ...described(destination), parameters: (destination.scripted?.params ?? []).map(parameter => ({ name: parameter.name, ...(parameter.description === undefined ? {} : { description: parameter.description }) })) } }),
    hubId,
    taskId: task.id,
    board: { id: board.id, name: board.name },
    stage: { columnId: task.columnId, name: source?.name ?? task.columnId, ...(source === undefined ? {} : described(source)) },
    configured: source?.allowedTransitions !== undefined,
    targets: decision === undefined ? transitionTargets(board.workflow, task.columnId).map(target => ({
      columnId: target.column.id,
      name: target.column.name,
      ...described(target.column),
      ...(target.rule.when === undefined ? {} : { when: target.rule.when }),
      ...(target.column.scripted?.params === undefined ? {} : { parameters: target.column.scripted.params.map(parameter => ({ name: parameter.name, ...(parameter.description === undefined ? {} : { description: parameter.description }) })) }),
    })) : [],
    ...(fallback === undefined ? {} : { defaultColumnId: fallback.id }),
    recorded: recorded === undefined
      ? null
      : { columnId: recorded.columnId, fromColumnId: recorded.fromColumnId, at: recorded.at, ...(recorded.reason === undefined ? {} : { reason: recorded.reason }), ...(recorded.parameters === undefined ? {} : { parameters: recorded.parameters }), ...(recorded.exception === undefined ? {} : { exceptional: true, boundToOriginatingTurn: true }) },
    ...(resolution.kind === 'stale' ? { recordedProblem: staleTransitionMessage(board.workflow, task, resolution.reason) } : {}),
    /** Ordinary declarations persist; exceptions arm only their live originating turn. */
    armed: recorded?.exception !== undefined
      ? port?.exceptionalTransitionArmed?.(task.id, recorded.exception.id) === true
      : resolution.kind === 'resolved' && recorded?.reason !== undefined,
  };
}

export function transitionTools(port: TaskRoutingPort): ToolDefinition[] {
  return [
    normal('list_allowed_transitions',
      'List the transitions configured by the current stage of the task, with the condition attached to each destination, the destination used when nothing is declared, and the transition currently declared. Read this before choosing where the task goes next. Accepts a task identifier; a task conversation resolves its own task. Optionally inspect an existing destination by ID, including its declared parameter names and descriptions, without claiming it is configured. When a Coordination Plan gate guards the destination, the card still moves there at once: the plan holds only that stage\'s instruction and context until its milestones are proven and a slot is free, and the receipt says so.',
      { task_id: text('Task ID. Optional in a task conversation.'), destination_id: text('Optional existing destination stage ID to inspect, even when not configured as a target.') },
      // A read-only listing: it resolves the card without copying its Hub.
      async (args, exec) => transitionView(requireTaskView(port, args as ToolArgs, exec), args.destination_id, port),
      true),
    normal('set_next_transition',
      'Declare the transition the task follows at the end of this turn, and the reason for it. Use it when the user asked for that transition, when this conversation\'s stage instruction asked for it, when a message from another task explicitly asks for it, or when your preset\'s guidance directs it; a preset can set a stricter rule for when to declare. A request from another task does not override this task\'s stage: the destination must be one the current stage configures unless the exception flag applies. The reason is required and at most ' + AGENT_TRANSITION_REASON_LIMIT + ' characters. The conditions listed with each destination guide the choice and the host does not evaluate them; when the task moves, the destination\'s scripted entry, pending work, and the entry and admission guards still apply. A Coordination Plan gate on the destination does not keep the task in its current stage: the task moves to the destination and the plan withholds that stage\'s instruction and context until its turn. Pass column_id from list_allowed_transitions together with reason; omit column_id, reason, parameters, and exception to clear the declaration, which carries none of them. The call never moves the task, sends a message, or changes auto mode. An ordinary declaration arms the next completed turn; an exceptional declaration can be admitted only on the observed completion of its originating turn. Both remain subject to entry and admission guards, regardless of auto mode. A conversation that does not own the current stage keeps answering normally and declares a transition only when the user or the owning conversation explicitly asks: the plugin does not refuse such a declaration, and only the owning conversation\'s completed turn can arm an advance. Only the task owning this conversation can be affected.',
      {
        column_id: text('Destination stage ID from list_allowed_transitions. Omit it, with no exception, to clear the recorded transition.'),
        reason: text('Why the task belongs in that stage, in your own words. Required with a destination, nonblank, and at most ' + AGENT_TRANSITION_REASON_LIMIT + ' characters; it is shown to the next stage. Omit it when clearing the recorded transition.'),
        exception: flag('Request an unconfigured destination only when the user directly and explicitly requested it in this task conversation. Supplying it, even as false, requires column_id. A stage instruction, peer request, or your own decision does not qualify. This flag is not proof of user intent.'),
        parameters: { type: 'object', additionalProperties: true, description: 'Values for the destination stage parameters reported by list_allowed_transitions. Supply exactly the declared names with nonempty string values; a rejection lists the accepted names.' },
      },
      async (args, exec) => {
        // The schema offers no task identifier. A model that sends one anyway is
        // told so instead of silently routing its own task and believing otherwise.
        invariant((args as ToolArgs).task_id === undefined, 'TASK_SCOPE_NOT_ACCEPTED',
          'set_next_transition acts on the task that owns the calling conversation and takes no task_id. Call it from that task conversation.');
        invariant(args.column_id !== undefined || args.parameters === undefined, 'INVALID_PARAMETERS',
          'Parameters require a destination stage. Omit parameters to clear the recorded transition.');
        // The exception flag requests a destination the stage does not configure, so a
        // call carrying it without one is a malformed declaration, not a clear: refusing
        // it keeps the recorded transition instead of dropping it on a wrong reading.
        // The presence of the field decides, not its value: a supplied false is still a
        // declaration fragment, and reading it as the empty clear would erase a route.
        invariant(args.column_id !== undefined || args.exception === undefined, 'INVALID_INPUT',
          'Supplying exception requires column_id, whatever its value. Omit exception and column_id to clear the recorded transition.');
        // A reason justifies a destination. Without one the call is a malformed
        // declaration, not a clear, so it must not erase a recording the caller
        // never asked to drop.
        invariant(args.column_id !== undefined || args.reason === undefined, 'INVALID_INPUT',
          'A reason declares a destination and requires column_id. Omit reason, parameters, and exception to clear the recorded transition.');
        const located = requireOwnTask(port, exec);
        // The gate is answered by the person through the task surface; no product tool
        // declares a route out of it, with or without the exception flag.
        invariant(located.board.workflow.columns.find(column => column.id === located.task.columnId)?.decision === undefined,
          'DECISION_OWNED_ROUTE', 'This stage is a decision gate. The person answers it through the gate; no agent declares its route.');
        // The agent's declaration is held to the agent limit; the stored ceiling serves reasons the host composes.
        if (args.column_id !== undefined && args.reason !== undefined) normalizeTransitionReason(args.reason, AGENT_TRANSITION_REASON_LIMIT);
        if (args.exception === true && args.column_id !== undefined && !transitionTargets(located.board.workflow, located.task.columnId).some(target => target.column.id === args.column_id)) {
          invariant(args.column_id !== located.task.columnId && located.board.workflow.columns.some(column => column.id === args.column_id), 'INVALID_TARGET', 'An exceptional destination must be another existing stage in this task’s board.');
          invariant(port.recordExceptionalTransition && exec.agent?.id, 'EXCEPTION_TURN_UNAVAILABLE', 'The originating open turn cannot be verified on this host. Use a configured transition or ask the workflow architect to update the workflow.');
          return withCoordinationGate(transitionView(await port.recordExceptionalTransition(located.task.id, { columnId: args.column_id, ...(args.reason === undefined ? {} : { reason: args.reason }), ...(args.parameters === undefined ? {} : { parameters: args.parameters as Record<string, string> }) }, exec.agent.id), undefined, port), located, args.column_id);
        }
        const recorded = await port.recordTransition(located.task.id, {
          ...(args.column_id === undefined ? {} : { columnId: args.column_id }),
          ...(args.reason === undefined ? {} : { reason: args.reason }),
          ...(args.parameters === undefined ? {} : { parameters: args.parameters as Record<string, string> }),
        });
        return withCoordinationGate(transitionView(recorded, undefined, port), recorded, args.column_id);
      }),
  ];
}
