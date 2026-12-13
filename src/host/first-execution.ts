import { entryInstruction } from '../domain/stage-entry.js';
import { planFirstExecution } from '../domain/first-execution.js';
import { KanbanError, invariant } from '../shared/errors.js';
import type { ConversationModelOutcome, ConversationPresetOutcome, CreateWorktreeInput } from '../shared/types.js';
import type { LocatedTask } from './hub-repository.js';

/** The task scope and ports one automatic first-execution preparation needs. */
export interface FirstExecutionPorts {
  locate(taskId: string): LocatedTask;
  createWorktree(taskId: string, draft: CreateWorktreeInput): Promise<void>;
  /** The open conversation the instructed stage already owns, when it has one. */
  existingConversation(taskId: string, columnId: string): string | undefined;
  /** Create the conversation the instructed stage owns and report what it became. */
  createConversation(taskId: string, columnId: string): Promise<FirstExecutionConversation>;
}

/**
 * What the creation of the first conversation reported. The model and preset
 * outcomes are transient — they belong to the command receipt that announces a
 * fallback, and are never stored on the task or the conversation.
 */
export interface FirstExecutionConversation {
  sessionId: string;
  model?: ConversationModelOutcome;
  preset?: ConversationPresetOutcome;
}

export interface FirstExecutionRequest {
  taskId: string;
  columnId: string;
  expectedEnteredAt: number;
  /** When set, the current workflow instruction must still equal this reviewed value. */
  expectedInstruction?: string;
  /** The planned creation's exact delivery identity, when its plan is releasing it. */
  deferredDeliveryId?: string;
}

export interface FirstExecutionPreparation {
  sessionId: string;
  /**
   * What became of the board's model, present only when this preparation created
   * the conversation. A preparation that found an open conversation has nothing to
   * announce: nobody changed that conversation's model.
   */
  model?: ConversationModelOutcome;
  /** What became of the board's default agent preset, on the same terms. */
  preset?: ConversationPresetOutcome;
}

/** The common entry guard: the stage, the persisted entry identity, and the task's busy state. */
function validateEntry(located: LocatedTask, request: FirstExecutionRequest): void {
  const task = located.task;
  invariant(task.columnId === request.columnId, 'TASK_MOVED', 'The task moved to another stage. Review the current stage before starting its first execution.');
  invariant(task.instructionPending?.columnId === request.columnId && task.instructionPending.enteredAt === request.expectedEnteredAt,
    'INSTRUCTION_ALREADY_RESOLVED', 'This stage entry was already resolved or replaced. Review the current entry before starting.');
  const instruction = entryInstruction(located.board.workflow.columns.find(column => column.id === request.columnId));
  invariant(instruction !== undefined, 'EMPTY_PROMPT', 'The stage has no entry instruction.');
  if (request.expectedInstruction !== undefined) {
    invariant(instruction === request.expectedInstruction, 'INSTRUCTION_CHANGED', 'The workflow instruction changed. Review the current instruction before starting.');
  }
  invariant(!task.operation, 'CONTEXT_OPERATION_PENDING', 'Resolve the task context operation before starting the first execution.');
  invariant(!task.pendingTransition, 'TASK_BUSY', 'Resolve the confirmed transition first.');
  // A planned creation owns this entry until the reviewed plan releases it, and only
  // the release names the delivery identity the creation recorded.
  if (task.deferredFirstStart?.status === 'held') {
    invariant(request.deferredDeliveryId !== undefined && task.deferredFirstStart.deliveryId === request.deferredDeliveryId,
      'COORDINATION_HELD', 'A Coordination Plan retains this first execution. Start the reviewed plan before preparing it.');
  }
  invariant(!located.project.operation, 'PROJECT_RELOCATING', 'Resolve the project relocation before starting the first execution.');
}

/**
 * The one host preparation for a creation-triggered first execution. It validates
 * the instructed entry, creates the default worktree when the task has none, and
 * creates the first conversation only after that worktree is ready. It never
 * sends: the caller arms the countdown or dispatches the instruction.
 */
export async function prepareFirstExecution(ports: FirstExecutionPorts, request: FirstExecutionRequest): Promise<FirstExecutionPreparation> {
  const located = ports.locate(request.taskId);
  validateEntry(located, request);
  // The stage owns the target conversation: an agent stage must not send its
  // instruction into the main conversation merely because that one is open.
  const existing = ports.existingConversation(located.task.id, request.columnId);
  if (existing !== undefined) return { sessionId: existing };
  const plan = planFirstExecution({
    task: located.task,
    project: located.project,
    workflow: located.board.workflow,
    columnId: request.columnId,
    mode: 'automatic',
    startRequested: true,
  });
  invariant(plan !== null && plan.start, 'INSTRUCTION_ALREADY_RESOLVED', 'The first execution is no longer pending.');
  if (plan.worktree === 'blocked') {
    throw new KanbanError('WORKTREE_BINDING_UNRESOLVED', 'Resolve the worktree binding in the Git section before starting the first execution.');
  }
  if (plan.worktree === 'create-default') {
    // Creation derives the collision-free title defaults itself, at the moment it
    // runs, so the preparation never holds a copy that could go stale.
    await ports.createWorktree(located.task.id, { mode: 'new' });
  }
  // The created conversation carries its own outcomes, so nothing here decides
  // what a refused model or preset costs: the receipt announces it, the board decides.
  return await ports.createConversation(located.task.id, request.columnId);
}
