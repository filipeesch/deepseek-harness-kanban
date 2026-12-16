import type { Board, FirstExecutionOutcome, HubState, HubTask, Project } from '../shared/types.js';
import type { TaskActivity } from '../domain/task-activity.js';
import type { CoordinationHold } from '../shared/coordination.js';
import { coordinationGatesOfTask } from '../domain/coordination-plan.js';
import type { ConversationIndexEntry } from '../domain/conversation-role.js';

/**
 * The one place a card payload is shaped. Two shapes exist so a listing stays
 * cheap and a detail read stays complete; both exclude the flow record and the
 * scripted ledger, which the drawer owns.
 */

/**
 * The stored task without the fields a tool payload never carries. The first-start
 * record is host state: a detailed read reports its outcome instead of the record.
 */
export function plainCard(task: HubTask): Omit<HubTask, 'history' | 'scripted' | 'firstStart' | 'instructionUpdate'> {
  const { history: _history, scripted: _ledger, firstStart: _firstStart, instructionUpdate: _instructionUpdate, ...rest } = task;
  return rest;
}

/**
 * What a card read says about coordination: only an actual retained request or a
 * retained first execution is a hold, never a future rule.
 */
export interface CardCoordination {
  held: boolean;
  hold?: CoordinationHold;
  /** The plan that retains this card's first execution, while it waits. */
  deferredFirstExecution?: { planId: string; status: 'held' | 'started' | 'failed' };
}

export function cardCoordination(task: HubTask): CardCoordination {
  const hold = task.heldEntry?.hold ?? task.pendingTransition?.coordination;
  const deferred = task.deferredFirstStart;
  return {
    held: hold !== undefined,
    ...(hold === undefined ? {} : { hold }),
    ...(deferred === undefined || deferred.status !== 'held' ? {} : { deferredFirstExecution: { planId: deferred.planId, status: deferred.status } }),
  };
}

export interface CompactCardInput {
  task: HubTask;
  hubId: string;
  activity: TaskActivity;
}

/**
 * The listing payload: no description and no attachments, with its coordination
 * hold and activity. A listing stays cheap; a caller that needs the files reads
 * one card in detail.
 */
export function compactCard(input: CompactCardInput): Record<string, unknown> {
  const { description: _description, attachments: _attachments, ...fields } = plainCard(input.task);
  return {
    ...fields,
    hubId: input.hubId,
    activity: input.activity,
    coordination: cardCoordination(input.task),
  };
}

export interface DetailCardInput {
  task: HubTask;
  hub: HubState;
  hubId: string;
  hubName: string;
  project: Project;
  board: Board;
  activity: TaskActivity;
  /** The creation-triggered start outcome; absent means none applies. */
  firstExecution?: FirstExecutionOutcome;
  /** One entry per attachment, each naming the path an agent can read. */
  attachmentDetails?: readonly DetailAttachment[];
  /**
   * The card's conversations by session ID. It is bindings and open state only, so a
   * detailed read never fetches a message body to list them.
   */
  conversations?: readonly ConversationIndexEntry[];
}

/** One attachment as a detail read reports it, with its readable host path. */
export interface DetailAttachment {
  id: string;
  name: string;
  bytes: number;
  path: string;
}

/** The detail payload: the compact card plus its context, description, and entry gates. */
export function detailCard(input: DetailCardInput): Record<string, unknown> {
  return {
    ...compactCard(input),
    description: input.task.description,
    project: input.project,
    board: { id: input.board.id, name: input.board.name },
    hub: { id: input.hubId, name: input.hubName },
    firstExecution: input.firstExecution ?? { status: 'not-applicable' },
    attachments: input.attachmentDetails ?? [],
    entryGates: coordinationGatesOfTask(input.hub, input.board, input.task.id),
    conversations: input.conversations ?? [],
  };
}
