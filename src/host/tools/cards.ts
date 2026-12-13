import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { HubState, HubTask } from '../../shared/types.js';
import type { KanbanApp } from '../app.js';
import { invariant } from '../../shared/errors.js';
import { conversationIndex } from '../../domain/conversation-role.js';
import { UNAVAILABLE_TASK_ACTIVITY, type TaskActivity, type TaskActivityOptions, type TaskActivitySource } from '../../domain/task-activity.js';
import { compactCard, detailCard, plainCard } from '../card-projection.js';
import { flag, normal, text } from './support.js';
import { assertAttachmentRemoval } from '../../domain/task-attachment.js';
import { hubScope, requireNamedTask, requireTask, resolveBoard, taskContext, type ToolArgs } from './scope.js';
import { firstExecutionOutcome } from '../../domain/first-start.js';

/** The largest card read a batch accepts; a larger request is truncated, not refused. */
const BATCH_CARD_LIMIT = 100;

interface CardScope { hubId: string; hub: HubState; boardId?: string }

/**
 * The scope one card listing runs in: an explicit board, an explicit Hub, or the
 * board of the calling task conversation. A pair that names both is checked, so a
 * Hub identifier can never be silently ignored. An ordinary chat that names
 * neither is rejected instead of guessing from the interface.
 */
function resolveCardScope(app: KanbanApp, args: ToolArgs, exec: Parameters<typeof taskContext>[1]): CardScope {
  // A named Hub owns the scope; a board identifier then has to belong to it.
  if (args.hub_id !== undefined) {
    const scope = hubScope(app, args.hub_id);
    if (args.board_id === undefined) return scope;
    const board = scope.hub.boards.find(value => value.id === args.board_id);
    invariant(board, 'BOARD_NOT_FOUND', 'Board does not exist in the selected Hub.');
    return { ...scope, boardId: board.id };
  }
  // A board identifier alone is resolved across Hubs, because the board is the scope.
  if (args.board_id !== undefined) {
    const found = app.hubs.findBoard(args.board_id);
    invariant(found, 'BOARD_NOT_FOUND', 'Board does not exist.');
    return { hubId: found.hubId, hub: found.hub, boardId: found.board.id };
  }
  // Neither identifier: the calling task owns both the Hub and the board, so one
  // lookup answers both halves of the scope.
  const located = taskContext(app, exec);
  invariant(located, 'BOARD_CONTEXT_REQUIRED', 'Pass board_id or hub_id, or use a conversation belonging to a task.');
  return { hubId: located.hubId, hub: located.hub, boardId: located.board.id };
}

/** One card's activity, or the explicit unavailable value when the host cannot be asked. */
async function readActivity(source: TaskActivitySource, task: HubTask, options?: TaskActivityOptions): Promise<TaskActivity> {
  try { return await source.activity(task, options); }
  catch { return UNAVAILABLE_TASK_ACTIVITY; }
}

async function activityByTask(source: TaskActivitySource, tasks: readonly HubTask[], options?: TaskActivityOptions): Promise<Map<string, TaskActivity>> {
  const entries = await Promise.all(tasks.map(async task => [task.id, await readActivity(source, task, options)] as const));
  return new Map(entries);
}

export function cardTools(app: KanbanApp, activity: TaskActivitySource = { activity: (task, options) => app.taskActivity(task, options) }, isProjectPlanner?: (session: unknown) => boolean): ToolDefinition[] {
  const intent = 'Use ONLY when the user explicitly requests this board change. Never use board cards as unsolicited internal progress tracking. This is not a TODO tool. ';
  return [
    normal('list_cards', 'Find tasks by board or by every board of a Hub, and filter by title/description, project, or workflow stage. Returns the compact card: identity, stage, worktree, activity, and its coordination hold when one applies, without the description. Read the body with get_card.', {
      board_id: text('Board ID. Optional in a task conversation.'),
      hub_id: text('Hub ID. Lists the tasks of every board of that Hub.'),
      query: text('Case-insensitive title or description query.'),
      project_id: text('Registered project ID.'),
      workflow_state: text('Column ID.'),
      limit: { type: 'integer', description: 'Maximum results, between 1 and 200.' },
    }, async (args, exec) => {
      const scope = resolveCardScope(app, args as ToolArgs, exec);
      const query = (args.query ?? '').toLowerCase();
      const limit = args.limit ?? 50;
      invariant(Number.isSafeInteger(limit) && limit >= 1 && limit <= 200, 'INVALID_LIMIT', 'limit must be between 1 and 200.');
      const tasks = scope.hub.tasks
        .filter(task => scope.boardId === undefined || task.boardId === scope.boardId)
        .filter(task => (!args.project_id || task.projectId === args.project_id)
          && (!args.workflow_state || task.columnId === args.workflow_state)
          && (!query || (task.title + ' ' + task.description).toLowerCase().includes(query)))
        // A Hub listing mixes boards and stage positions, so it is ordered by board first.
        .sort((left, right) => (scope.boardId === undefined ? left.boardId.localeCompare(right.boardId) : 0) || left.position - right.position)
        .slice(0, limit);
      const activities = await activityByTask(activity, tasks, { wait: false });
      return tasks.map(task => compactCard({
        task,
        hubId: scope.hubId,
        activity: activities.get(task.id) ?? UNAVAILABLE_TASK_ACTIVITY,
      }));
    }, true),
    normal('get_card', 'Read one task in full: its description, project, board and Hub, its activity, its Coordination Plan membership and entry gates, and its retained first execution while one is held. The payload lists the card\'s conversations by session ID with the agent, the open or closed state, and whether it currently runs the stage; the tool description identifies that index and points to read_conversation, under its own authorization, without fetching message bodies; a card read never fetches message bodies. The description is only available through this read.', {
      task_id: text('Task ID. Optional in a task conversation.'),
    }, async (args, exec) => {
      // A status read is also the supported recovery edge for an accepted first start
      // whose guarded local write has not landed yet; it never waits on the start itself.
      await app.recoverFirstStart(requireTask(app, args as ToolArgs, exec).task.id);
      const located = requireTask(app, args as ToolArgs, exec);
      const { task, hub, hubId } = located;
      // A card whose first start is still running reports activity from facts the host
      // already resolved: its own durable read must not wait on that startup I/O.
      const ownActivity = await readActivity(activity, task, { wait: false });
      return detailCard({
        task,
        hub,
        hubId,
        hubName: hub.name,
        project: located.project,
        board: located.board,
        activity: ownActivity,
        firstExecution: firstExecutionOutcome(task),
        conversations: conversationIndex(task, located.board.workflow),
        // Each attachment reports the path an agent reads with its own file tools,
        // so a file added after the conversation began is still discoverable.
        attachmentDetails: app.taskAttachmentPaths(task).map(entry => ({
          id: entry.attachment.id,
          name: entry.attachment.name,
          bytes: entry.attachment.bytes,
          path: entry.path,
        })),
      });
    }, true),
    normal('get_cards', 'Read several cards in one call with the compact payload. Missing identifiers are reported separately, and a request above the batch limit is truncated explicitly with the identifiers it dropped.', {
      task_ids: { type: 'array', items: { type: 'string' }, description: 'Task IDs to read.', required: true },
    }, async (args) => {
      const requested = [...new Set(args.task_ids.map(value => value.trim()))].filter(value => value.length > 0);
      invariant(requested.length > 0, 'INVALID_INPUT', 'Provide at least one task ID.');
      const bounded = requested.slice(0, BATCH_CARD_LIMIT);
      const dropped = requested.slice(BATCH_CARD_LIMIT);
      // One pass over the Hubs resolves the whole batch, so a hundred identifiers do not
      // clone a Hub a hundred times.
      const located = new Map(app.hubs.locateMany(bounded).map(entry => [entry.task.id, entry] as const));
      const missing = bounded.filter(taskId => !located.has(taskId));
      const cards = bounded.flatMap(taskId => located.get(taskId) ?? []);
      const activities = await activityByTask(activity, cards.map(entry => entry.task), { wait: false });
      return {
        cards: cards.map(entry => compactCard({
          task: entry.task,
          hubId: entry.hubId,
          activity: activities.get(entry.task.id) ?? UNAVAILABLE_TASK_ACTIVITY,
        })),
        missing,
        truncated: dropped.length > 0,
        ...(dropped.length === 0 ? {} : { dropped }),
      };
    }, true),
    normal('create_card', intent + 'Create in the board\'s initial column, on the destination board and with an eligible project from that board\'s Hub, both named explicitly in every conversation. The board is never inferred from the calling task or the interface selection, and the project must be registered and adopted by its scope, so a published project has to be adopted first and a project outside the board scope is refused. board_id, project_id, a nonblank title, and a nonblank Markdown description are required; a missing or invalid value is refused before any card, attachment, or execution is created. When that stage has an entry instruction, the host queues the first execution in the background and the call returns the saved card without waiting for it; read get_card to learn whether that start is pending, dispatched, failed, or not applicable. Pass coordination_plan_id to create the card into an editable Coordination Plan for planned first execution: the card and its membership persist together, and the first execution stays held until the reviewed plan releases it. Use auto_mode to enable automatic advance after completed turns. Use list_hubs, list_boards, and list_projects to select scope.', {
      board_id: text('Board ID. Required in every conversation; never inferred from the calling task.', true),
      project_id: text('Registered project ID from the board\'s Hub. Required; it must be eligible for the destination board.', true),
      title: text('Task title. Required and nonblank.', true),
      description: text('Markdown task description. Required and nonblank.', true),
      auto_mode: flag('Enable automatic stage advance for the created task.'),
      attachments: { type: 'array' as const, items: { type: 'string' as const }, description: 'Absolute host paths to attach. Every path is resolved before the task is created, so one unreadable path creates no task.' },
      coordination_plan_id: text('Planner-only intent: an editable Coordination Plan of this Hub; the plan may name cards on other boards and projects. The card and its membership persist together, and the first execution stays held until the reviewed plan releases it. The plan write itself belongs to the planner surface, so this argument only names an existing plan.'),
    }, async (args, exec) => {
      const boardId = args.board_id;
      invariant(typeof boardId === 'string' && boardId.trim().length > 0, 'INVALID_INPUT', 'Pass an explicit nonblank board_id; discover one with list_hubs and list_boards. It is never inferred from the calling task or the interface selection.');
      const description = args.description;
      invariant(typeof description === 'string' && description.trim().length > 0, 'INVALID_INPUT', 'Pass a nonblank Markdown description for the new task.');
      const { board, hub } = resolveBoard(app, { ...args, board_id: boardId } as ToolArgs, exec);
      // Planned creation is the project planner's intent, and the calling preset is
      // the only authority; an unreadable preset refuses it instead of widening.
      if (args.coordination_plan_id !== undefined) {
        const session = (exec as unknown as { agent?: { session?: unknown } }).agent?.session;
        invariant(typeof args.coordination_plan_id === 'string' && args.coordination_plan_id.trim().length > 0, 'INVALID_INPUT', 'Pass a nonblank coordination_plan_id or omit it for an ordinary creation.');
        invariant(session !== undefined && isProjectPlanner?.(session) === true, 'INVALID_INPUT', 'Planned creation belongs to the project planner preset. Create the card without a plan, or ask the planner to author it.');
      }
      const { task: current, firstExecution } = await app.createTaskAndStart({
        boardId: board.id,
        projectId: args.project_id,
        title: args.title,
        description,
        ...(args.auto_mode === true ? { autoMode: true } : {}),
        ...(args.attachments === undefined || args.attachments.length === 0 ? {} : { attachments: args.attachments }),
        ...(args.coordination_plan_id === undefined ? {} : { coordinationPlanId: args.coordination_plan_id }),
      }, true);
      return { ...plainCard(current), hubId: hub.id, firstExecution };
    }),
    normal('edit_card', intent + 'Change exactly one card you name explicitly: its title, its description, or its attachments, at any stage, without messaging or starting task conversations. task_id is required in every conversation, including when the target is the card of the calling conversation; resolve it from card context or discovery, and a blank or unknown identifier is refused rather than falling back to the calling card. Supply at least one change: a nonblank title, a description, attachment paths to add, or attachment IDs to remove. An omitted title or description preserves the stored value, a supplied description replaces it, and an empty description clears it; a confirmation alone is not a change. Adding attachments takes absolute host paths. Removing an attachment deletes its stored bytes, so it requires confirmed:true.', {
      task_id: text('Task ID of the card to change. Required in every conversation, including a task conversation. Name the card you intend to change, resolving it from card context or discovery; when that is the card this conversation belongs to, pass its ID too. A blank ID is refused.', true),
      title: text('Replacement title. Nonblank when supplied; omit to preserve the stored title.'),
      description: text('Replacement Markdown description. Omit to preserve the stored description; an empty string clears it.'),
      attachments: { type: 'array' as const, items: { type: 'string' as const }, description: 'Absolute host paths to add to the task. An empty list adds nothing.' },
      remove_attachments: { type: 'array' as const, items: { type: 'string' as const }, description: 'Attachment IDs to remove. Each removal deletes the stored bytes. An empty list removes nothing.' },
      confirmed: flag('Confirm the attachment removals; without it a removal is refused. A confirmation alone changes nothing.'),
    }, async (args) => {
      const located = requireNamedTask(app, args as ToolArgs);
      const paths = args.attachments ?? [];
      const removals = args.remove_attachments ?? [];
      invariant(args.title === undefined || args.title.trim().length > 0, 'INVALID_EDIT', 'A replacement title must be nonblank; omit title to preserve the stored one.');
      invariant(args.title !== undefined || args.description !== undefined || paths.length > 0 || removals.length > 0, 'INVALID_EDIT', 'Provide a nonblank title, a description, attachment paths to add, or attachment IDs to remove.');
      // Validation belongs to the command that performs the write, not to this layer:
      // checking here and again there would let a concurrent change pass the first
      // check and then conflict inside the command, after some files were written.
      // An unconfirmed or unknown removal is refused before any byte is touched.
      // One command owns the whole edit: the attachments and the text are written in
      // the same lane turn, so a concurrent deletion cannot interleave between them.
      await app.command({
        type: 'task.edit', hubId: located.hubId, taskId: located.task.id,
        ...(args.title !== undefined ? { title: args.title } : {}),
        ...(args.description !== undefined ? { description: args.description } : {}),
        ...(paths.length === 0 ? {} : { attachmentPaths: paths }),
        ...(removals.length === 0 ? {} : { removeAttachmentIds: removals }),
        ...(removals.length === 0 ? {} : { confirmed: args.confirmed === true }),
      });
      const current = app.hubs.requireTask(located.task.id).task;
      return { ...plainCard(current), hubId: located.hubId, attachments: app.taskAttachmentsOf(current) };
    }),
  ];
}
