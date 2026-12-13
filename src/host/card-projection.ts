import type { Board, FirstExecutionOutcome, HubRelation, HubState, HubTask, Project } from '../shared/types.js';
import type { TaskActivity } from '../domain/task-activity.js';
import type { ConversationIndexEntry } from '../domain/conversation-role.js';
import { EPIC_ROLLUP_LIMIT, epicChildren, otherEndpoint, relationReference, type RelationReference } from '../domain/card-relation.js';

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

export interface CompactCardInput {
  task: HubTask;
  hubId: string;
  relations: readonly HubRelation[];
  activity: TaskActivity;
}

/**
 * The listing payload: no description and no attachments, with relation
 * references and activity. A listing stays cheap; a caller that needs the files
 * reads one card in detail.
 */
export function compactCard(input: CompactCardInput): Record<string, unknown> {
  const { description: _description, attachments: _attachments, ...fields } = plainCard(input.task);
  return {
    ...fields,
    hubId: input.hubId,
    activity: input.activity,
    relations: input.relations.map(relation => relationReference(relation, input.task.id)),
  };
}

/** One relation as a detail read reports it: the reference plus the other card. */
export interface DetailRelation extends RelationReference {
  otherTitle?: string;
  otherColumnId?: string;
}

/** One direct child of an epic in the roll-up. */
export interface EpicRollupChild {
  id: string;
  title: string;
  columnId: string;
  activity: TaskActivity;
}

/** The bounded roll-up of a card's direct children. */
export interface EpicRollup {
  children: EpicRollupChild[];
  total: number;
  truncated: boolean;
}

export interface DetailCardInput {
  task: HubTask;
  hubId: string;
  hubName: string;
  project: Project;
  board: Board;
  relations: readonly HubRelation[];
  activity: TaskActivity;
  relationDetails: readonly DetailRelation[];
  /** The creation-triggered start outcome; absent means none applies. */
  firstExecution?: FirstExecutionOutcome;
  epicRollup?: EpicRollup;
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

/** The detail payload: the compact card plus its context, description, and relations. */
export function detailCard(input: DetailCardInput): Record<string, unknown> {
  return {
    ...compactCard(input),
    description: input.task.description,
    project: input.project,
    board: { id: input.board.id, name: input.board.name },
    hub: { id: input.hubId, name: input.hubName },
    relations: input.relationDetails,
    firstExecution: input.firstExecution ?? { status: 'not-applicable' },
    attachments: input.attachmentDetails ?? [],
    conversations: input.conversations ?? [],
    ...(input.epicRollup === undefined ? {} : { epicRollup: input.epicRollup }),
  };
}

/** The relations of one card with the other endpoint's title and stage, when it exists. */
export function detailRelations(hub: HubState, relations: readonly HubRelation[], taskId: string): DetailRelation[] {
  return relations.map(relation => {
    const reference = relationReference(relation, taskId);
    const other = hub.tasks.find(task => task.id === reference.otherTaskId);
    return other === undefined
      ? reference
      : { ...reference, otherTitle: other.title, otherColumnId: other.columnId };
  });
}

/** The direct children of one epic, bounded, with the total and the truncation signal. */
export function directChildren(hub: HubState, taskId: string, limit = EPIC_ROLLUP_LIMIT): { tasks: HubTask[]; total: number; truncated: boolean } {
  const children = epicChildren(hub, taskId);
  const tasks = children
    .map(relation => hub.tasks.find(task => task.id === otherEndpoint(relation, taskId)))
    .filter((task): task is HubTask => task !== undefined);
  return { tasks: tasks.slice(0, limit), total: tasks.length, truncated: tasks.length > limit };
}
