import { z } from 'zod';
import { KanbanError } from '../../shared/errors.js';
import { isDomainId } from '../validation.js';
import { PROJECT_KEY_PATTERN } from '../project-key.js';

/**
 * The layout of one transfer archive, as pure data.
 *
 * The archive is a ZIP. Its first entry is the manifest, which states everything
 * an import needs to plan (boards, levels, task summaries, advisories) without
 * reading the rest, and its last entry is the trailer, whose absence marks an
 * export that was aborted. Entry names are built only by the helpers here, and
 * every name read from an archive passes through {@link assertSafeEntryName}.
 *
 * Nothing in this module touches the filesystem, a clock, or a Hub.
 */

/** The marker that proves a manifest is this format rather than arbitrary JSON. */
export const ARCHIVE_FORMAT = 'dsh-kanban-hub';
/** The format version this installation writes, and the newest it reads. */
export const ARCHIVE_VERSION = 1;
/**
 * The largest JSON record (the manifest, a task record, a sidecar) an import parses.
 *
 * A record is parsed with one synchronous `JSON.parse`, so its size is its time on the main thread. Measured on the
 * development machine, parsing takes about 0.6 ms per MB: 16 MB is about 9 ms, 32 MB about 19 ms and 64 MB about
 * 42 ms, which would leave no margin against the 50 ms budget. 16 MB keeps a single parse near a fifth of the budget
 * and still holds a manifest of some 350 000 tasks or a single task with tens of thousands of notes. Session logs and
 * attachments are not records and are streamed, so they are not bound by this.
 */
export const ARCHIVE_MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
/** The largest single entry an import inflates; a larger declared or actual size blocks the import. */
export const ARCHIVE_MAX_ENTRY_BYTES = 64 * 1024 * 1024 * 1024;
/** The largest number of entries an import accepts. */
export const ARCHIVE_MAX_ENTRIES = 1_000_000;

export const MANIFEST_ENTRY = 'manifest.json';
export const PROJECTS_ENTRY = 'projects.json';
export const SCHEDULES_ENTRY = 'hub/schedules.json';
export const COORDINATION_ENTRY = 'hub/coordination.json';
export const TRAILER_ENTRY = 'done.json';

/** The directory one board's revision log is stored under. */
export const boardRevisionsEntry = (boardId: string): string => 'boards/' + boardId + '/revisions.json';
export const taskEntry = (taskId: string): string => 'tasks/' + taskId + '/task.json';
/** One conversation's question state: projection, drafts, and revision attempts. */
export const taskQuestionsEntry = (taskId: string, sessionId: string): string => 'tasks/' + taskId + '/questions/' + sessionId + '.json';
export const taskBundleEntry = (taskId: string): string => 'tasks/' + taskId + '/branch.bundle';
export const taskAttachmentEntry = (taskId: string, attachmentId: string): string => 'tasks/' + taskId + '/attachments/' + attachmentId;
/** One session as JSON Lines: the header on the first line, then one event per line. */
export const taskSessionEntry = (taskId: string, sessionId: string): string => 'tasks/' + taskId + '/sessions/' + sessionId + '.jsonl';
export const taskAnswerFileEntry = (taskId: string, sessionId: string, fileId: string): string => 'tasks/' + taskId + '/answers/' + sessionId + '/' + fileId;

const identifier = z.string().refine(isDomainId, 'Expected a safe identifier.');
const nonblank = z.string().refine(value => value.trim().length > 0, 'Expected nonblank text.');
const projectKey = z.string().regex(PROJECT_KEY_PATTERN, 'A project key must be a lowercase slug.');
const level = z.enum(['config', 'tasks']);

/** One exported board. */
export const manifestBoardSchema = z.strictObject({
  boardId: identifier,
  name: nonblank,
  level,
  workflowYaml: nonblank,
  presetMode: z.enum(['operator', 'host']).nullable(),
  /** Null means the board allows every project; an empty list closes it to creation. */
  projectKeys: z.array(projectKey).nullable(),
  stageIdentities: z.record(identifier, identifier).nullable(),
});

/** One exported task, summarized so an import can plan without reading its entries. */
export const manifestTaskSchema = z.strictObject({
  taskId: identifier,
  boardId: identifier,
  /** The identity (published key when set, otherwise local key) of the task's project. */
  projectKey,
  title: nonblank,
  /** The task's branch when its bundle is in the archive; null otherwise. */
  branch: nonblank.nullable(),
  /** Every conversation exported for the task, subagents included. */
  conversationCount: z.number().int().nonnegative(),
  attachmentCount: z.number().int().nonnegative(),
});

export const manifestProjectSchema = z.strictObject({
  /** The project's identity in the exporting Hub. */
  key: projectKey,
  name: nonblank,
  /** The repository default branch, so an import can resolve a bundle's base. */
  defaultBranch: nonblank.nullable(),
  isGit: z.boolean(),
});

export const manifestAdvisorySchema = z.strictObject({ boardName: nonblank, reason: z.literal('external-script-source'), detail: nonblank });
export const manifestOmittedPlanSchema = z.strictObject({ planId: identifier, ownerTitle: z.string(), missingBoardName: nonblank });

export const manifestSchema = z.strictObject({
  format: z.string(),
  version: z.number(),
  origin: z.strictObject({ hubName: z.string() }),
  categories: z.strictObject({ conversations: z.boolean(), attachments: z.boolean(), code: z.boolean() }),
  boards: z.array(manifestBoardSchema),
  projects: z.array(manifestProjectSchema),
  tasks: z.array(manifestTaskSchema),
  scheduleCount: z.number().int().nonnegative(),
  planCount: z.number().int().nonnegative(),
  advisories: z.array(manifestAdvisorySchema),
  omittedPlans: z.array(manifestOmittedPlanSchema),
});
export type ArchiveManifest = z.infer<typeof manifestSchema>;
export type ManifestBoard = z.infer<typeof manifestBoardSchema>;
export type ManifestTask = z.infer<typeof manifestTaskSchema>;
export type ManifestProject = z.infer<typeof manifestProjectSchema>;

/**
 * The trailer states what a complete archive holds; an archive without it is incomplete.
 * `entryCount` is the number of entries written BEFORE the trailer itself, so a reader
 * compares it with the entry list minus the trailer.
 */
export const trailerSchema = z.strictObject({ entryCount: z.number().int().nonnegative(), complete: z.literal(true) });
export type ArchiveTrailer = z.infer<typeof trailerSchema>;

function refuse(code: 'TRANSFER_INVALID_DOCUMENT' | 'TRANSFER_UNSUPPORTED_VERSION' | 'TRANSFER_EMPTY' | 'TRANSFER_UNSAFE_ENTRY', message: string, details?: Record<string, unknown>): never {
  throw new KanbanError(code, message, details);
}

/**
 * Parse one decoded manifest payload.
 *
 * The version is checked before the shape, so an archive written by a newer
 * installation reports that fact instead of a list of unknown-field problems.
 * Every refusal names one condition, because the person choosing the file can
 * only act on one at a time.
 */
export function parseManifest(payload: unknown): ArchiveManifest {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) refuse('TRANSFER_INVALID_DOCUMENT', 'The manifest is not a Kanban Hub export.');
  const record = payload as Record<string, unknown>;
  if (record.format !== ARCHIVE_FORMAT) refuse('TRANSFER_INVALID_DOCUMENT', 'The manifest is not a Kanban Hub export.');
  if (typeof record.version !== 'number' || !Number.isInteger(record.version) || record.version < 1) refuse('TRANSFER_INVALID_DOCUMENT', 'The manifest states no readable format version.');
  if (record.version > ARCHIVE_VERSION) {
    refuse('TRANSFER_UNSUPPORTED_VERSION', 'This archive was written by a newer version of the plugin (format ' + String(record.version) + '). This installation reads format ' + String(ARCHIVE_VERSION) + '; update the plugin to import it.', { version: record.version, supported: ARCHIVE_VERSION });
  }
  const parsed = manifestSchema.safeParse(payload);
  if (!parsed.success) refuse('TRANSFER_INVALID_DOCUMENT', 'The manifest is not valid: ' + parsed.error.issues.slice(0, 3).map(issue => issue.path.join('.') + ' ' + issue.message).join('; '));
  const manifest = parsed.data;
  if (manifest.boards.length === 0) refuse('TRANSFER_EMPTY', 'The archive carries no board to import.');
  const folded = manifest.boards.map(board => board.name.trim().toLocaleLowerCase());
  if (new Set(folded).size !== folded.length) refuse('TRANSFER_INVALID_DOCUMENT', 'The archive names the same board twice; board names must be unique within a Hub.');
  if (new Set(manifest.boards.map(board => board.boardId)).size !== manifest.boards.length) refuse('TRANSFER_INVALID_DOCUMENT', 'The archive repeats a board identifier.');
  if (new Set(manifest.tasks.map(task => task.taskId)).size !== manifest.tasks.length) refuse('TRANSFER_INVALID_DOCUMENT', 'The archive repeats a task identifier.');
  const boardLevels = new Map(manifest.boards.map(board => [board.boardId, board.level]));
  const projects = new Set(manifest.projects.map(project => project.key));
  for (const task of manifest.tasks) {
    if (boardLevels.get(task.boardId) !== 'tasks') refuse('TRANSFER_INVALID_DOCUMENT', 'Task "' + task.title + '" belongs to a board the archive did not export with tasks.');
    if (!projects.has(task.projectKey)) refuse('TRANSFER_INVALID_DOCUMENT', 'Task "' + task.title + '" names a project the archive does not carry.');
  }
  return manifest;
}

/** The manifest as the exact text an export stores; key order is fixed, and no clock or path is written. */
export function serializeManifest(manifest: ArchiveManifest): string {
  return JSON.stringify({
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    origin: { hubName: manifest.origin.hubName },
    categories: { conversations: manifest.categories.conversations, attachments: manifest.categories.attachments, code: manifest.categories.code },
    boards: manifest.boards.map(board => ({
      boardId: board.boardId, name: board.name, level: board.level, workflowYaml: board.workflowYaml, presetMode: board.presetMode,
      projectKeys: board.projectKeys === null ? null : [...board.projectKeys],
      stageIdentities: board.stageIdentities === null ? null : Object.fromEntries(Object.entries(board.stageIdentities).sort(([left], [right]) => left.localeCompare(right))),
    })),
    projects: manifest.projects.map(project => ({ key: project.key, name: project.name, defaultBranch: project.defaultBranch, isGit: project.isGit })),
    tasks: manifest.tasks.map(task => ({ taskId: task.taskId, boardId: task.boardId, projectKey: task.projectKey, title: task.title, branch: task.branch, conversationCount: task.conversationCount, attachmentCount: task.attachmentCount })),
    scheduleCount: manifest.scheduleCount,
    planCount: manifest.planCount,
    advisories: manifest.advisories.map(item => ({ boardName: item.boardName, reason: item.reason, detail: item.detail })),
    omittedPlans: manifest.omittedPlans.map(item => ({ planId: item.planId, ownerTitle: item.ownerTitle, missingBoardName: item.missingBoardName })),
  });
}

/**
 * Refuse an archive entry name that could address anything outside the archive:
 * an absolute path, a drive prefix, a backslash, a parent or empty segment, or a
 * control character. A safe name is returned unchanged.
 */
export function assertSafeEntryName(name: string): string {
  const unsafe = (reason: string): never => refuse('TRANSFER_UNSAFE_ENTRY', 'The archive entry "' + name.replace(/[\u0000-\u001f\u007f]/g, '?') + '" is not safe: ' + reason + '.', { entry: name });
  if (name.length === 0 || name.length > 1024) unsafe('its name is empty or too long');
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is refused here.
  if (/[\u0000-\u001f\u007f]/.test(name)) unsafe('it contains a control character');
  if (name.includes('\\')) unsafe('it uses a backslash');
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) unsafe('it is an absolute path');
  const segments = name.split('/');
  const last = segments.length - 1;
  if (segments.some((segment, index) => segment === '' && index !== last) || segments.some(segment => segment === '.' || segment === '..')) unsafe('it contains an empty, "." or ".." segment');
  return name;
}

/** The total size an import would write for a manifest's tasks, used by the plan's counts only. */
export function countManifest(manifest: ArchiveManifest, boardId: string): { tasks: number; conversations: number; branches: number } {
  let tasks = 0; let conversations = 0; let branches = 0;
  for (const task of manifest.tasks) {
    if (task.boardId !== boardId) continue;
    tasks += 1; conversations += task.conversationCount; if (task.branch !== null) branches += 1;
  }
  return { tasks, conversations, branches };
}

/** Which gzip magic number a previous workflow export starts with. */
export function isPreviousGzipExport(head: Uint8Array): boolean {
  return head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b;
}

/**
 * The payload of `tasks/<taskId>/task.json`.
 *
 * The task record and its notes are stored as the Hub holds them, as plain JSON, and
 * validated by the Hub's own schema when they are imported. The archive adds only what
 * a record cannot say about itself: which conversation entries it carries and which of
 * them are subagents of another.
 */
export interface ArchivedTaskPayload {
  readonly task: unknown;
  readonly notes: readonly unknown[];
  /** Every exported conversation of the task, subagents included. */
  readonly sessions: ReadonlyArray<{ readonly sessionId: string; readonly parentSessionId: string | null }>;
  /** The branch and the commit it was exported at; present when the task had a branch and code was exported. */
  readonly branch: { readonly name: string; readonly tip: string; readonly base: string | null; readonly bundled: boolean } | null;
}

/** The payload of one `tasks/<taskId>/questions/<sessionId>.json` entry. */
export interface ArchivedQuestionState {
  readonly projection: unknown | null;
  readonly drafts: unknown | null;
  readonly revisions: unknown | null;
  /** The draft answer files this conversation holds: identity and recorded name, by the archive path they travel at. */
  readonly answerFiles: ReadonlyArray<{ readonly id: string; readonly name: string; readonly bytes: number }>;
}

/** The payload of `hub/schedules.json`. */
export interface ArchivedSchedules { readonly schedules: readonly unknown[] }
/** The payload of `hub/coordination.json`. */
export interface ArchivedCoordination { readonly plans: readonly unknown[]; readonly entries: readonly unknown[]; readonly releases: readonly unknown[] }
/** The payload of `projects.json`: the projects the archive's tasks need, as the Hub holds them minus machine paths. */
export interface ArchivedProjects { readonly projects: ReadonlyArray<{ readonly key: string; readonly projectId: string }> }
/** The payload of one `boards/<boardId>/revisions.json` entry: the encoded revision log. */
export interface ArchivedRevisionLog { readonly log: unknown }
