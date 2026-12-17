import type { HubState, HubTask, Note } from '../../shared/types.js';
import type { ManifestTask } from './archive-format.js';

/**
 * The pure rules that turn an archived task into one the destination Hub accepts:
 * the single normalizer that removes execution state, the classifier that decides
 * which tasks are written at all, and the note carrier.
 */

/** What the destination decides about one task; the archive never does. */
export interface NeutralTaskInput {
  /** The board the task lands on in the destination (a copy has a new identifier). */
  boardId: string;
  /** The destination project the task's identity resolved to. */
  projectId: string;
  /** The task's directory: the project folder, or the recreated checkout. */
  effectiveCwd: string;
  /** The conversations restored for the task, subagents included; every one arrives closed. */
  sessionIds: readonly string[];
  /** Keep the attachment records; false when the attachment bytes were left out of the archive. Defaults to true. */
  keepAttachments?: boolean;
}

/**
 * Produce the importable form of an archived task.
 *
 * It clears every record of work in flight (the checkout operation, the pending and
 * recorded transitions, the entry instruction and its update, both first starts, the
 * held entry, scripted state, held and released messages), the checkout and its
 * workspace binding, and auto mode, which is removed so the task arrives disabled.
 * It keeps the identity, text, stage, position, stage entry, history, attachments,
 * timestamps, and the "continue in the base project" choice.
 *
 * Every restored conversation is listed in both `sessionIds` and `closedSessionIds`:
 * the Hub requires a closed conversation to belong to its task, so a closed session
 * is a member of both lists, and `sessionRoles` keeps only the restored ones. The
 * stage entry and history stay as they are: the Hub invariants do not tie either
 * to the cleared fields, and keeping them is what preserves "same stage, same order".
 *
 * The input is not modified.
 */
export function neutralizeTask(task: HubTask, input: NeutralTaskInput): HubTask {
  const next: HubTask = structuredClone(task);
  next.boardId = input.boardId;
  next.projectId = input.projectId;
  next.effectiveCwd = input.effectiveCwd;
  next.worktree = null;
  next.operation = null;
  const sessions = [...new Set(input.sessionIds)];
  next.sessionIds = sessions;
  next.closedSessionIds = [...sessions];
  if (next.sessionRoles !== undefined) {
    const kept = Object.fromEntries(Object.entries(next.sessionRoles).filter(([sessionId]) => sessions.includes(sessionId)));
    if (Object.keys(kept).length === 0) delete next.sessionRoles;
    else next.sessionRoles = kept;
  }
  delete next.pendingTransition;
  delete next.instructionPending;
  delete next.instructionUpdate;
  delete next.firstStart;
  delete next.deferredFirstStart;
  delete next.heldEntry;
  delete next.scripted;
  delete next.scriptedHandoff;
  delete next.recordedTransition;
  delete next.unclaimedWorktrees;
  delete next.worktreeWorkspaceId;
  delete next.worktreeWorkspaceOwned;
  delete next.heldMessages;
  delete next.releasedMessages;
  delete next.autoMode;
  if (input.keepAttachments === false) delete next.attachments;
  return next;
}

/** What an import does with one archived task. */
export type TaskVerdict = 'import' | 'skip-exists' | 'skip-project' | 'skip-board';

export interface TaskClassification {
  readonly taskId: string;
  readonly title: string;
  readonly verdict: TaskVerdict;
  /** The board the task lands on; null when it is skipped. */
  readonly boardId: string | null;
  /** Why the task is skipped; null when it is imported. */
  readonly reason: string | null;
}

/**
 * Decide, for every archived task, whether it is written.
 *
 * A task whose identifier the Hub already holds is skipped before anything else, with
 * its notes, attachments, and conversations: import never overwrites. A task whose
 * board has no destination (the board was skipped or is unknown) or whose project was
 * ignored is skipped too. A task identifier is unique across the whole installation, so
 * `elsewhere` names the identifiers other Hubs hold: such a task is skipped as well, because
 * writing it would be refused by the cross-Hub ownership rule. `boardMap` maps the archive's board identifier to the board
 * the task lands on, which differs for a board imported as a copy; `null` means the
 * board is not imported.
 */
export function classifyTasks(
  hub: Pick<HubState, 'tasks'>,
  archived: readonly Pick<ManifestTask, 'taskId' | 'boardId' | 'projectKey' | 'title'>[],
  boardMap: ReadonlyMap<string, string | null>,
  ignoredProjectKeys: ReadonlySet<string> = new Set(),
  elsewhere: ReadonlySet<string> = new Set(),
): TaskClassification[] {
  const existing = new Set(hub.tasks.map(task => task.id));
  return archived.map((task): TaskClassification => {
    const skip = (verdict: TaskVerdict, reason: string): TaskClassification => ({ taskId: task.taskId, title: task.title, verdict, boardId: null, reason });
    if (existing.has(task.taskId)) return skip('skip-exists', 'The task already exists in this Hub; it was left unchanged.');
    if (elsewhere.has(task.taskId)) return skip('skip-exists', 'The task already exists in another Hub of this installation; it was left unchanged.');
    const destination = boardMap.get(task.boardId);
    if (destination === undefined || destination === null) return skip('skip-board', 'The board of this task was not imported.');
    if (ignoredProjectKeys.has(task.projectKey)) return skip('skip-project', 'Its project was ignored in the project mapping.');
    return { taskId: task.taskId, title: task.title, verdict: 'import', boardId: destination, reason: null };
  });
}

/** The notes one task brings, with their identifiers and task reference unchanged. */
export interface TaskNotes {
  readonly notes: Note[];
  /** Note identifiers the Hub already holds for another task; the apply must not write those. */
  readonly conflicts: string[];
}

/**
 * Carry one task's notes. Identifiers and the task reference are kept; a note whose
 * identifier already exists in the Hub is reported instead of written, because the
 * Hub requires note identifiers to be unique and an import never overwrites.
 */
export function remapNotes(taskId: string, notes: readonly Note[], existingNoteIds: ReadonlySet<string> = new Set()): TaskNotes {
  const kept: Note[] = []; const conflicts: string[] = []; const seen = new Set<string>();
  for (const note of notes) {
    if (note.taskId !== taskId) continue;
    if (existingNoteIds.has(note.id) || seen.has(note.id)) { conflicts.push(note.id); continue; }
    seen.add(note.id);
    kept.push(structuredClone(note));
  }
  return { notes: kept, conflicts };
}
