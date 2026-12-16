import { randomUUID } from 'node:crypto';
import type { AutoAdvancePlan } from '../domain/auto-advance.js';
import { hasPendingUserWork } from '../domain/pending-user-work.js';
import { blocksAdvance } from '../domain/auto-mode-hold.js';
import { entryInstruction } from '../domain/stage-entry.js';
import { advanceArmedFor, declaredTransitionReason, resolveAdvanceRoute, routesThroughDeterministicStage } from '../domain/transition-route.js';
import { KanbanError, invariant } from '../shared/errors.js';
import type { AdvanceOrigin, Column, HubState, PendingTransition, PendingUserWork, Task, Workflow } from '../shared/types.js';
import { ownsStage } from '../domain/conversation-role.js';
import { currentStageIdentity, evaluateCoordinationEntry } from '../domain/coordination-plan.js';
import type { LocatedTaskView } from './hub-repository.js';

/** The task scope and the ports one advance admission needs. */
export interface AdvanceAdmissionDeps {
  /** Read-only task view; the admission only reads it and re-reads after the pending-work await. */
  locate(taskId: string): LocatedTaskView;
  transact(hubId: string, change: (draft: HubState) => void): Promise<unknown>;
  /** Pending user work across every conversation of the task, read fresh. */
  pending(task: Task): Promise<PendingUserWork>;
  dispatch(): Promise<void>;
  report(error: unknown): void;
}

/**
 * A task that cannot advance right now: blocked by the one shared rule, or no
 * longer armed the way the admitted origin requires. A turn that ended before the
 * user disabled auto mode, or before the declaration was cleared, is dropped here.
 */
function blocked(located: LocatedTaskView, origin: AdvanceOrigin): boolean {
  return blocksAdvance(located.task) || !advanceArmedFor(origin, located.board.workflow, located.task);
}

/**
 * Re-resolution against the current workflow: the captured destination must
 * still be the one the current recording resolves to. A recording that stopped
 * resolving is a stale-transition failure of its own, so the coordinator can
 * record the matching pause instead of a generic one.
 */
function requireRoute(destination: Column, workflow: Workflow, task: Task): void {
  const route = resolveAdvanceRoute(workflow, task);
  if (route.kind === 'stale') throw new KanbanError('TRANSITION_STALE', route.message);
  invariant(route.kind === 'advance' && route.plan.destination?.id === destination.id,
    'INVALID_TARGET', 'The automatic advance destination changed. Review the workflow before retrying.');
}

function requireSameDestination(located: LocatedTaskView, plan: AutoAdvancePlan): void {
  invariant(plan.destination !== undefined, 'INVALID_TARGET', 'The automatic advance has no destination.');
  requireRoute(plan.destination, located.board.workflow, located.task);
}

/**
 * The origin-specific half of the arming condition, re-read inside the durable
 * transaction so an admission cannot outlive the state that justified it.
 */
function requireArmed(origin: AdvanceOrigin, workflow: Workflow, task: Task): void {
  // The entry can turn scripted between the settle read and this transaction;
  // that is a routing-owner change, not a lost auto-mode setting, so it reports
  // its own failure instead of borrowing the origin's error code.
  invariant(!routesThroughDeterministicStage(workflow, task), 'INVALID_TARGET', 'The task entered a stage that owns its routing, which does not advance through a turn.');
  invariant(advanceArmedFor(origin, workflow, task),
    origin === 'auto' ? 'AUTO_MODE_DISABLED' : 'TRANSITION_STALE',
    origin === 'auto' ? 'Auto mode is no longer enabled.' : 'The declared transition no longer applies.');
}

/**
 * The one host admission path for a turn-end advance: validate the task and the
 * captured destination, resolve the target conversation, re-read pending user
 * work immediately before the durable decision, persist exactly one transition,
 * and let the drain place and dispatch it.
 *
 * The origin only decides which arming condition must still hold and how the
 * record is presented; the destination, the reason, and the delivery are the
 * same for an armed auto-mode task and for a transition the agent declared.
 *
 * A task that is busy, moved, or still owed user input is skipped without a
 * pause. A destination that no longer resolves, or a task that changed before
 * the transaction committed, throws and the coordinator records the admission
 * failure instead of retrying silently.
 */
export async function admitTurnAdvance(deps: AdvanceAdmissionDeps, taskId: string, plan: AutoAdvancePlan, origin: AdvanceOrigin, isCurrent: () => boolean = () => true, ownerSessions?: readonly string[]): Promise<void> {
  if (!isCurrent()) return;
  const located = deps.locate(taskId);
  if (blocked(located, origin) || located.task.columnId !== plan.fromColumnId) return;
  requireSameDestination(located, plan);
  const destination = plan.destination!;
  const instruction = entryInstruction(destination);
  const latest = deps.locate(taskId);
  if (!isCurrent() || blocked(latest, origin) || latest.task.columnId !== plan.fromColumnId) return;
  requireSameDestination(latest, plan);
  // Finish reading the view before the pending-work await: the transaction below
  // revalidates the mutable conditions against its draft and throws the matching
  // conflict, while a task that stopped resolving returns quietly before it.
  // The reason belongs to the destination, not to the origin: an auto-mode task
  // that declared its route still carries the justification into the next stage.
  const reason = declaredTransitionReason(latest.board.workflow, latest.task);
  // Unadmitted exceptional intent never lends its parameters to an independent
  // automatic default, even if the workflow later configures that destination.
  const parameters = latest.task.recordedTransition?.exception === undefined ? latest.task.recordedTransition?.parameters : undefined;
  const destinationIdentity = currentStageIdentity(latest.board, destination.id);
  const transition: PendingTransition = {
    id: randomUUID(), fromColumnId: plan.fromColumnId, columnId: destination.id, mode: instruction !== undefined ? 'run' : 'move', status: 'waiting', origin,
    ...(latest.task.stageEntry === undefined ? {} : { sourceEntryId: latest.task.stageEntry.id }),
    ...(destinationIdentity === undefined ? {} : { destinationStageIdentity: destinationIdentity }),
    ...(reason === undefined ? {} : { reason }),
    ...(parameters === undefined ? {} : { parameters: { ...parameters } }),
    ...(instruction !== undefined ? { text: instruction } : {}),
  };
  const hubId = latest.hubId;
  // The settle evaluation and the durable decision are different observations:
  // a question, approval, or queued prompt admitted in between stops the advance.
  // An unreadable wait state is not idle either, and is a hold rather than a failure.
  let waitState: PendingUserWork;
  try { waitState = await deps.pending(latest.task); }
  catch (error) { deps.report(error); return; }
  if (!isCurrent() || hasPendingUserWork(waitState)) return;
  let accepted = false;
  await deps.transact(hubId, draft => {
    if (!isCurrent()) return;
    const value = draft.tasks.find(candidate => candidate.id === taskId)!;
    invariant(!value.operation && !value.pendingTransition, 'REVISION_CONFLICT', 'Task changed before the automatic advance could be admitted.');
    invariant(value.columnId === plan.fromColumnId, 'REVISION_CONFLICT', 'Task moved before the automatic advance could be admitted.');
    invariant(value.autoMode?.hold === undefined, 'REVISION_CONFLICT', 'Task was paused before the automatic advance could be admitted.');
    const board = draft.boards.find(candidate => candidate.id === value.boardId);
    invariant(board !== undefined, 'INVALID_TARGET', 'The automatic advance destination changed.');
    requireArmed(origin, board.workflow, value);
    // The conversation that ended the turn must still own the stage in the transaction
    // that moves it; a role change between settle and admission drops the advance.
    if (ownerSessions !== undefined && !ownerSessions.some(sessionId => ownsStage(value, board.workflow, value.columnId, sessionId))) return;
    requireRoute(destination, board.workflow, value);
    // A matching gate is enforced before the request is placed: the admission still
    // records the authorized request, marked with the hold it faces.
    const coordination = evaluateCoordinationEntry(draft, board, value.id, destination.id);
    if (coordination.kind === 'hold') transition.coordination = coordination.hold;
    else delete transition.coordination;
    value.pendingTransition = transition;
    if (value.autoMode?.pause !== undefined) delete value.autoMode.pause;
    accepted = true;
  });
  if (accepted) await deps.dispatch();
}