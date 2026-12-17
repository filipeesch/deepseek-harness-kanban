import type { Board, HubSchedule, HubState, HubTask, Note, Project, TransferBoardSelection, TransferCategories, TransferEstimate, TransferOmittedPlan } from '../../shared/types.js';
import type { CoordinationEntryFact, CoordinationPlan, CoordinationRelease } from '../../shared/coordination.js';

/**
 * What an export selection means, as pure functions over a Hub and the choices the
 * person made: which tasks travel, which projects they need, which Coordination
 * Plans can be carried, and an approximate size per category.
 *
 * Nothing here reads a file, a clock, or a Git repository; sizes that live outside
 * the Hub arrive through {@link TransferSizing}.
 */

/** Where sizes that the Hub record does not hold come from. A missing size counts as zero. */
export interface TransferSizing {
  /** The stored size of one conversation, from the session persistence `stat`. */
  sessionBytes(sessionId: string): number | undefined;
  /** The estimated size of one task's Git bundle. */
  bundleBytes(taskId: string): number | undefined;
  /** The conversations exported for a task, subagents included; defaults to the task's own list. */
  sessionIdsOf?(task: HubTask): readonly string[];
  /** The stored size of one board's revision log. */
  revisionBytes?(boardId: string): number | undefined;
}

const utf8 = (value: string): number => Buffer.byteLength(value, 'utf8');
const sizeOf = (value: unknown): number => utf8(JSON.stringify(value));

/** The boards selected at the given level, as a set of identifiers. */
function boardsAt(selections: readonly TransferBoardSelection[], level: TransferBoardSelection['level']): Set<string> {
  return new Set(selections.filter(selection => selection.level === level).map(selection => selection.boardId));
}

/** The tasks of the boards selected at `tasks`, in the order the Hub stores them. */
export function tasksOfSelection(hub: HubState, selections: readonly TransferBoardSelection[]): HubTask[] {
  const boards = boardsAt(selections, 'tasks');
  return hub.tasks.filter(task => boards.has(task.boardId));
}

/** The Coordination aggregate an export carries, and the plans it leaves out. */
export interface PlanOmissionResult {
  /** The identifiers of the plans the archive carries. */
  readonly carried: string[];
  readonly omitted: TransferOmittedPlan[];
  readonly plans: CoordinationPlan[];
  /** The entry facts of the carried plans' members. */
  readonly entries: CoordinationEntryFact[];
  /** The releases of the carried plans, and no other. */
  readonly releases: CoordinationRelease[];
}

/**
 * Decide which Coordination Plans an export can carry.
 *
 * A plan travels only when its own board and the board of every member are selected
 * at `tasks`: otherwise an import would receive a plan naming a card it never got,
 * which the Hub schema refuses. An omitted plan names the first board that
 * prevents it, in the order the plan's board and then its members are checked.
 */
export function planOmissions(hub: HubState, selections: readonly TransferBoardSelection[]): PlanOmissionResult {
  const withTasks = boardsAt(selections, 'tasks');
  const boardName = (boardId: string): string => hub.boards.find(board => board.id === boardId)?.name ?? boardId;
  const taskById = new Map(hub.tasks.map(task => [task.id, task]));
  const carried: string[] = [];
  const omitted: TransferOmittedPlan[] = [];
  const plans: CoordinationPlan[] = [];
  for (const plan of hub.coordination?.plans ?? []) {
    let missing: string | undefined;
    if (!withTasks.has(plan.boardId)) missing = boardName(plan.boardId);
    else {
      for (const memberId of plan.members) {
        const member = taskById.get(memberId);
        if (member === undefined) { missing = '(unknown board)'; break; }
        if (!withTasks.has(member.boardId)) { missing = boardName(member.boardId); break; }
      }
    }
    if (missing === undefined) { carried.push(plan.id); plans.push(plan); }
    else omitted.push({ planId: plan.id, ownerTitle: taskById.get(plan.ownerTaskId)?.title ?? '', missingBoardName: missing });
  }
  const carriedIds = new Set(carried);
  const members = new Set(plans.flatMap(plan => plan.members));
  return {
    carried, omitted, plans,
    entries: (hub.coordination?.entries ?? []).filter(entry => members.has(entry.taskId)),
    releases: (hub.coordination?.releases ?? []).filter(release => carriedIds.has(release.planId)),
  };
}

/** One project an export names, by the identity the destination matches it on. */
export interface NeededProject {
  /** The project's id in the exporting Hub; never written to the archive. */
  readonly projectId: string;
  /** The identity: the published key when the project carries one, otherwise its local key. */
  readonly key: string;
  readonly name: string;
  readonly defaultBranch: string | null;
  readonly isGit: boolean;
}

const identityOf = (project: Project): string => project.publishedKey ?? project.projectKey;

/** The projects the given tasks belong to, in the order the Hub stores them. */
export function neededProjects(hub: HubState, tasks: readonly HubTask[]): NeededProject[] {
  const ids = new Set(tasks.map(task => task.projectId));
  return hub.projects.filter(project => ids.has(project.id)).map(project => ({
    projectId: project.id, key: identityOf(project), name: project.name,
    defaultBranch: project.defaultBranch ?? null, isGit: project.gitRootPath !== undefined,
  }));
}

/** The schedule definitions of the given projects, in the order the Hub stores them. */
export function schedulesOfProjects(hub: HubState, projectIds: ReadonlySet<string> | readonly string[]): HubSchedule[] {
  const ids = new Set(projectIds);
  return (hub.schedules ?? []).filter(schedule => ids.has(schedule.projectId));
}

/** The notes of one task, in the order the Hub stores them. */
export function notesOfTask(hub: HubState, taskId: string): Note[] {
  return hub.notes.filter(note => note.taskId === taskId);
}

/** The board fields an archive carries, as the estimate counts them. */
const boardConfiguration = (board: Board): unknown => ({
  name: board.name, workflowYaml: board.workflowYaml, defaultPresetMode: board.defaultPresetMode ?? null,
  allowedProjectKeys: board.allowedProjectKeys ?? null, localStageIdentities: board.localStageIdentities ?? null,
});

/**
 * An approximate size per category for one selection, in bytes.
 *
 * Configuration counts every selected board, and the Hub-level records a board
 * with tasks brings (projects, schedules, carried plans). Tasks count each task
 * record with its notes. Conversations, attachments, and code count only while their
 * category is on, so switching one off drops exactly that line.
 */
export function estimateTransfer(input: { hub: HubState; boards: readonly TransferBoardSelection[]; categories: TransferCategories; sizing: TransferSizing }): TransferEstimate {
  const { hub, categories, sizing } = input;
  const selected = new Set(input.boards.map(board => board.boardId));
  const tasks = tasksOfSelection(hub, input.boards);
  let configuration = 0;
  for (const board of hub.boards) {
    if (!selected.has(board.id)) continue;
    configuration += sizeOf(boardConfiguration(board));
  }
  for (const boardId of boardsAt(input.boards, 'tasks')) configuration += sizing.revisionBytes?.(boardId) ?? 0;
  if (tasks.length > 0) {
    const needed = neededProjects(hub, tasks);
    configuration += sizeOf(needed.map(project => ({ key: project.key, name: project.name, defaultBranch: project.defaultBranch, isGit: project.isGit })));
    configuration += sizeOf(schedulesOfProjects(hub, needed.map(project => project.projectId)));
    const coordination = planOmissions(hub, input.boards);
    if (coordination.plans.length > 0) configuration += sizeOf({ plans: coordination.plans, entries: coordination.entries, releases: coordination.releases });
  }
  let taskBytes = 0; let conversations = 0; let attachments = 0; let code = 0;
  for (const task of tasks) {
    taskBytes += sizeOf({ task, notes: notesOfTask(hub, task.id) });
    if (categories.conversations) {
      const ids = sizing.sessionIdsOf?.(task) ?? [...new Set([...task.sessionIds, ...task.closedSessionIds])];
      for (const sessionId of new Set(ids)) conversations += sizing.sessionBytes(sessionId) ?? 0;
    }
    if (categories.attachments) for (const attachment of task.attachments ?? []) attachments += attachment.bytes;
    if (categories.code) code += sizing.bundleBytes(task.id) ?? 0;
  }
  return { configuration, tasks: taskBytes, conversations, attachments, code };
}
