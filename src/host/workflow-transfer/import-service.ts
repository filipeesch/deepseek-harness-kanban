import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { SessionHeader } from '@deepseek-ai/dsh-session';
import { KanbanError, problem } from '../../shared/errors.js';
import type {
  HubSchedule, HubState, HubTask, Note, Project, ProjectInput, TaskAttachment, TransferBranchStatus, TransferItemOutcome, TransferProjectCandidate, TransferProjectDecision,
  TransferTaskOutcome, WorkflowImportDecision, WorkflowImportEntry, WorkflowImportOutcome, WorkflowImportPlan, WorkflowImportResult,
} from '../../shared/types.js';
import type { CoordinationEntryFact, CoordinationPlan, CoordinationRelease } from '../../shared/coordination.js';
import { isDomainId } from '../../domain/validation.js';
import { taskAttachment } from '../../domain/schema-parts.js';
import { decodeRevisionLog } from '../../domain/revisions/log.js';
import {
  ARCHIVE_MAX_MANIFEST_BYTES, COORDINATION_ENTRY, MANIFEST_ENTRY, PROJECTS_ENTRY, SCHEDULES_ENTRY, TRAILER_ENTRY,
  boardRevisionsEntry, countManifest, parseManifest, taskAnswerFileEntry, taskAttachmentEntry, taskBundleEntry, taskEntry, taskQuestionsEntry, taskSessionEntry, trailerSchema,
  type ArchiveManifest, type ArchivedCoordination, type ArchivedProjects, type ArchivedQuestionState, type ArchivedRevisionLog, type ArchivedSchedules, type ArchivedTaskPayload, type ManifestTask,
} from '../../domain/workflow-transfer/archive-format.js';
import { transferBoard, type TransferBoard } from '../../domain/workflow-transfer/document.js';
import { boardNameKey, planTransfer, settleEntry, type TransferEntryPlan } from '../../domain/workflow-transfer/plan.js';
import { ignoredProjectKeys, planProjectMapping, validateProjectDecisions, type ResolvedProjectDecision } from '../../domain/workflow-transfer/project-mapping.js';
import { classifyTasks, neutralizeTask, remapNotes, type TaskClassification } from '../../domain/workflow-transfer/task-import.js';
import type { ImportBoardInput, ImportEntryInput, ImportResult } from '../board-administration.js';
import type { QuestionDraftStore, QuestionRevisionStore, QuestionStore } from '../question-storage.js';
import type { RevisionStore } from '../revision-storage.js';
import { branchNameProblem, isCommitId, restoreBranch, type BranchRestore, type GitRunner } from './git-bundles.js';
import { redactPaths } from './redact.js';
import type { TransferProgressRegistry } from './progress.js';
import { restoreSession, type SessionCopyPersistence, type SliceTimer } from './sessions.js';
import { assertNotPreviousGzip, ZipArchiveReader } from './zip.js';

/**
 * The import service: read an uploaded archive against a Hub, and apply it.
 *
 * Reading writes nothing. Applying is deliberately not atomic: boards, tasks,
 * schedules, and plans are each applied on their own and the result enumerates every
 * outcome. Nothing existing is overwritten or deleted, every large entry is streamed
 * from the archive file, and a task is committed to the Hub only after the files that
 * can still be removed were written, so a failure rolls back exactly what that one
 * task wrote.
 */

/** The Hub registry surface the importer uses; a HubRepository satisfies it. */
export interface TransferImportHubs {
  requireHub(hubId: string): HubState;
  hub(hubId: string): { transact<T>(change: (draft: HubState) => T | Promise<T>): Promise<T> };
  /** Every task identifier of every Hub of the installation; identifiers are unique across Hubs. Absent means only the destination Hub is checked. */
  allTaskIds?(): ReadonlySet<string>;
}

/** Where task attachment and answer-file bytes are stored; a TaskAttachmentStore satisfies it. */
export interface TransferFileStore {
  storeStream(ownerId: string, attachment: Pick<TaskAttachment, 'id' | 'name' | 'bytes'>, source: Readable): Promise<void>;
  remove(ownerId: string, attachment: Pick<TaskAttachment, 'id' | 'name'>): Promise<void>;
}

export interface TransferImportDeps {
  hubs: TransferImportHubs;
  /** The stored uploads; require() resolves an upload id to its file and refuses an unknown one. */
  uploads: { require(uploadId: string): Promise<string>; discard(uploadId: string): Promise<void>; /** The bytes free where the import writes; absent skips the space check. */ freeBytes?(): Promise<number | undefined> };
  /** The board writer; BoardAdministration.importBoards satisfies it. */
  boards: { importBoards(input: ImportBoardInput): Promise<ImportResult> };
  projects: {
    /** Register a project from a folder the person chose; it validates the folder and returns the stored project. */
    register(hubId: string, input: ProjectInput): Promise<Project>;
  };
  /** Prepare the native workspace of an adopted project. Optional: a failure is reported and never fails the import. */
  workspaces?: { ensureProject(hubId: string, projectId: string): Promise<void> };
  sessions: SessionCopyPersistence;
  attachments: TransferFileStore;
  questions: {
    projections: Pick<QuestionStore, 'save' | 'remove'>;
    drafts: Pick<QuestionDraftStore, 'save' | 'remove'>;
    revisions: Pick<QuestionRevisionStore, 'save' | 'remove'>;
    /** The draft answer files of one conversation, owned by the conversation's identifier. */
    answerFiles: TransferFileStore;
  };
  /** Board revision logs; only save is used, and only for boards this import created. */
  revisionsStore: Pick<RevisionStore, 'save'>;
  git: {
    /** The command runner of the project's repository; undefined when the project is not a Git repository. */
    runnerFor(projectId: string): Promise<GitRunner | undefined>;
    /** Create the task's worktree on an existing branch under the destination's worktree base path. */
    createWorktree(taskId: string, input: { branch: string; path?: string }): Promise<{ path: string; effectiveCwd?: string; owned?: boolean }>;
  };
  /** Called once a worktree is bound to an imported task, so the host can point its conversations at the checkout. */
  onWorktreeReady?: (taskId: string, worktreePath: string, sessionIds: readonly string[]) => void | Promise<void>;
  /** An absolute directory for the temporary bundle files. */
  scratchDir: string;
  progress?: Pick<TransferProgressRegistry, 'begin' | 'advance' | 'finish' | 'fail'>;
  /** Records the duration of each synchronous slice of a session log, for the host work metrics. */
  timer?: SliceTimer;
  ids?: () => string;
  report?: (error: unknown) => void;
}

export interface TransferImporter {
  read(request: { hubId: string; uploadId: string }): Promise<WorkflowImportPlan>;
  apply(request: { hubId: string; uploadId: string; decisions: readonly WorkflowImportDecision[]; projects: readonly TransferProjectDecision[]; progressId?: string }): Promise<WorkflowImportResult>;
}

const LIMIT = ARCHIVE_MAX_MANIFEST_BYTES;
/** Free space kept in reserve while an import unpacks, so a transfer never fills the disk. */
const IMPORT_FREE_MARGIN_BYTES = 256 * 1024 * 1024;

function refuse(code: string, message: string, details?: Record<string, unknown>): never {
  throw new KanbanError(code, message, details);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function readJson(reader: ZipArchiveReader, name: string, label: string): Promise<unknown> {
  if (!reader.has(name)) refuse('TRANSFER_INVALID_DOCUMENT', 'The archive has no ' + label + ' entry "' + name + '".', { entry: name });
  const buffer = await reader.readEntryBuffer(name, LIMIT);
  try { return JSON.parse(buffer.toString('utf8')) as unknown; }
  catch { return refuse('TRANSFER_INVALID_DOCUMENT', 'The archive entry "' + name + '" is not valid JSON.', { entry: name }); }
}

/** The trailer proves the export finished; without it the archive is an aborted download. */
async function verifyTrailer(reader: ZipArchiveReader): Promise<void> {
  const incomplete = (): never => refuse('TRANSFER_INCOMPLETE', 'the archive is incomplete: the export that wrote it did not finish');
  if (!reader.has(TRAILER_ENTRY)) incomplete();
  let value: unknown;
  try { value = JSON.parse((await reader.readEntryBuffer(TRAILER_ENTRY, 64 * 1024)).toString('utf8')); } catch { incomplete(); }
  const parsed = trailerSchema.safeParse(value);
  if (!parsed.success) incomplete();
  const total = reader.entries.length;
  // The exporter counts the entries it wrote before the trailer, so the trailer itself is excluded.
  if (parsed.data!.entryCount !== total - 1) incomplete();
}

async function openArchive(deps: TransferImportDeps, uploadId: string): Promise<{ reader: ZipArchiveReader; manifest: ArchiveManifest }> {
  const file = await deps.uploads.require(uploadId);
  await assertNotPreviousGzip(file);
  const reader = await ZipArchiveReader.open(file);
  try {
    if (!reader.has(MANIFEST_ENTRY)) refuse('TRANSFER_INVALID_DOCUMENT', 'The archive has no manifest.');
    let payload: unknown;
    try { payload = JSON.parse((await reader.readEntryBuffer(MANIFEST_ENTRY, LIMIT)).toString('utf8')); }
    catch (error) {
      if (error instanceof KanbanError) throw error;
      return refuse('TRANSFER_INVALID_DOCUMENT', 'The manifest is not valid JSON.');
    }
    const manifest = parseManifest(payload);
    await verifyTrailer(reader);
    return { reader, manifest };
  } catch (error) {
    await reader.close().catch(() => undefined);
    throw error;
  }
}

interface Sidecars {
  /** The exporting Hub's project id to the project's identity. */
  keyBySourceProjectId: Map<string, string>;
  schedules: unknown[];
  scheduleCountByKey: Record<string, number>;
}

async function readSidecars(reader: ZipArchiveReader, manifest: ArchiveManifest): Promise<Sidecars> {
  const keyBySourceProjectId = new Map<string, string>();
  if (reader.has(PROJECTS_ENTRY)) {
    const value = await readJson(reader, PROJECTS_ENTRY, 'projects') as Partial<ArchivedProjects>;
    for (const item of Array.isArray(value.projects) ? value.projects : []) {
      if (isRecord(item) && typeof item.key === 'string' && typeof item.projectId === 'string') keyBySourceProjectId.set(item.projectId, item.key);
    }
  }
  let schedules: unknown[] = [];
  if (manifest.scheduleCount > 0 && reader.has(SCHEDULES_ENTRY)) {
    const value = await readJson(reader, SCHEDULES_ENTRY, 'schedules') as Partial<ArchivedSchedules>;
    schedules = Array.isArray(value.schedules) ? [...value.schedules] : [];
  }
  const scheduleCountByKey: Record<string, number> = {};
  for (const schedule of schedules) {
    const key = isRecord(schedule) && typeof schedule.projectId === 'string' ? keyBySourceProjectId.get(schedule.projectId) : undefined;
    if (key !== undefined) scheduleCountByKey[key] = (scheduleCountByKey[key] ?? 0) + 1;
  }
  return { keyBySourceProjectId, schedules, scheduleCountByKey };
}

function transferBoards(manifest: ArchiveManifest): TransferBoard[] {
  return manifest.boards.map(board => transferBoard({
    name: board.name, workflowYaml: board.workflowYaml,
    ...(board.presetMode === null ? {} : { presetMode: board.presetMode }),
    ...(board.projectKeys === null ? {} : { projectKeys: board.projectKeys }),
    ...(board.stageIdentities === null ? {} : { stageIdentities: board.stageIdentities }),
  }));
}

function candidatesOf(manifest: ArchiveManifest, sidecars: Sidecars, hub: HubState): TransferProjectCandidate[] {
  return planProjectMapping(manifest.projects, manifest.tasks, sidecars.scheduleCountByKey, hub.projects);
}

/** One entry whose settled destination no longer describes this Hub. */
function staleEntry(entry: TransferEntryPlan, detail: string): TransferEntryPlan {
  return { ...entry, destination: 'blocked', blockReason: 'stale-plan', detail, orphaned: [], realigned: [] };
}

/**
 * The plan recomputed against the Hub as it is now, with the person's settlements
 * applied. A settlement is applied only when the entry still describes the board the
 * person saw; otherwise the entry is reported as stale and nothing is written for it.
 */
function settleEntries(hub: HubState, manifest: ArchiveManifest, boards: readonly TransferBoard[], decisions: readonly WorkflowImportDecision[]): TransferEntryPlan[] {
  const plan = planTransfer({ hub, boards, hubId: hub.id, origin: manifest.origin.hubName });
  const names = new Set(plan.entries.map(entry => boardNameKey(entry.name)));
  const byName = new Map(decisions.map(decision => [boardNameKey(decision.name), decision]));
  for (const name of byName.keys()) {
    if (!names.has(name)) refuse('TRANSFER_UNKNOWN_ENTRY', 'The settlement names a board the archive does not carry: ' + name + '.');
  }
  return plan.entries.map(entry => {
    const decision = byName.get(boardNameKey(entry.name));
    if (decision === undefined) return entry;
    const settled = settleEntry({ entry, decision });
    if (settled.destination !== 'create' && settled.destination !== 'copy' && settled.destination !== 'replace') return settled;
    if (decision.settlement === 'skip' && entry.destination === 'create') {
      return staleEntry(entry, 'A board with this name exists now, so skipping it would leave an unrelated board behind. Read the file again.');
    }
    if (decision.settlement !== 'skip' && (decision.targetBoardId ?? null) !== entry.targetBoardId) {
      return staleEntry(entry, 'The board this entry targets changed while the import was being prepared. Read the file again.');
    }
    return settled;
  });
}

function importEntryOf(entry: TransferEntryPlan, board: TransferBoard): ImportEntryInput {
  return {
    name: entry.name, destination: entry.destination, targetBoardId: entry.targetBoardId, copyName: entry.copyName,
    workflowYaml: board.workflowYaml, presetMode: board.presetMode,
    projectScope: board.projectKeys === null ? undefined : [...board.projectKeys],
    stageIdentities: board.stageIdentities,
  };
}

function reasonOf(error: unknown): string {
  const failure = problem(error);
  const cause = failure.details !== undefined && typeof failure.details.cause === 'string' ? ' ' + failure.details.cause : '';
  return redactPaths(failure.message + cause);
}

/** The destination board one archived board landed on. */
interface BoardDestination { readonly id: string; readonly name: string }

interface ApplyContext {
  deps: TransferImportDeps;
  hubId: string;
  reader: ZipArchiveReader;
  manifest: ArchiveManifest;
  boardDestinations: Map<string, BoardDestination | null>;
  projectIdByKey: Map<string, string>;
}

export function createTransferImporter(deps: TransferImportDeps): TransferImporter {
  const ids = deps.ids ?? randomUUID;
  const report = (error: unknown): void => { try { deps.report?.(error); } catch { /* reporting never fails an import */ } };

  async function read(request: { hubId: string; uploadId: string }): Promise<WorkflowImportPlan> {
    const hub = deps.hubs.requireHub(request.hubId);
    const { reader, manifest } = await openArchive(deps, request.uploadId);
    try {
      const sidecars = await readSidecars(reader, manifest);
      const planned = planTransfer({ hub, boards: transferBoards(manifest), hubId: hub.id, origin: manifest.origin.hubName });
      const entries: WorkflowImportEntry[] = planned.entries.map((entry, index) => {
        const board = manifest.boards[index]!;
        const counts = countManifest(manifest, board.boardId);
        return { ...entry, level: board.level, taskCount: counts.tasks, conversationCount: counts.conversations, branchCount: counts.branches };
      });
      return {
        hubId: hub.id, origin: manifest.origin.hubName, uploadId: request.uploadId, entries,
        projects: candidatesOf(manifest, sidecars, hub),
        scheduleCount: manifest.scheduleCount, planCount: manifest.planCount, omittedPlans: manifest.omittedPlans,
      };
    } finally { await reader.close(); }
  }

  async function apply(request: { hubId: string; uploadId: string; decisions: readonly WorkflowImportDecision[]; projects: readonly TransferProjectDecision[]; progressId?: string }): Promise<WorkflowImportResult> {
    deps.hubs.requireHub(request.hubId);
    const { reader, manifest } = await openArchive(deps, request.uploadId);
    let result: WorkflowImportResult;
    try {
      if (request.progressId !== undefined) deps.progress?.begin(request.progressId, 'applying', manifest.tasks.length);
      try { result = await applyArchive(reader, manifest, request); }
      catch (error) {
        if (request.progressId !== undefined) deps.progress?.fail(request.progressId, reasonOf(error));
        throw error;
      }
      if (request.progressId !== undefined) deps.progress?.finish(request.progressId, Math.max(manifest.tasks.length, 0));
    } finally { await reader.close().catch(() => undefined); }
    // The upload goes only once the apply completed, so a refused request can be corrected and retried.
    await deps.uploads.discard(request.uploadId);
    return result;
  }

  async function applyArchive(reader: ZipArchiveReader, manifest: ArchiveManifest, request: { hubId: string; decisions: readonly WorkflowImportDecision[]; projects: readonly TransferProjectDecision[]; progressId?: string }): Promise<WorkflowImportResult> {
    const hubId = request.hubId;
    const hub0 = deps.hubs.requireHub(hubId);
    await assertSpaceFor(reader);
    const sidecars = await readSidecars(reader, manifest);
    const boards = transferBoards(manifest);
    const settled = settleEntries(hub0, manifest, boards, request.decisions);
    const candidates = candidatesOf(manifest, sidecars, hub0);
    const resolved = validateProjectDecisions(candidates, request.projects);
    const ignored = ignoredProjectKeys(resolved);

    // (1) Adopted projects. One failed adoption skips only that project's tasks and schedules.
    const projectIdByKey = new Map<string, string>();
    const adoptionFailures = new Map<string, string>();
    const adoptedProjects: WorkflowImportResult['adoptedProjects'] = [];
    for (const decision of resolved) {
      if (decision.action === 'link') projectIdByKey.set(decision.key, decision.projectId);
      else if (decision.action === 'adopt') {
        const source = manifest.projects.find(project => project.key === decision.key)!;
        try {
          const project = await deps.projects.register(hubId, { name: source.name, projectPath: decision.path, publishedKey: decision.key });
          projectIdByKey.set(decision.key, project.id);
          adoptedProjects.push({ key: decision.key, projectId: project.id, name: project.name });
          try { await deps.workspaces?.ensureProject(hubId, project.id); } catch (error) { report(error); }
        } catch (error) { adoptionFailures.set(decision.key, 'Its project could not be registered from the chosen folder: ' + reasonOf(error)); }
      }
    }

    // (2) Boards.
    const imported = await deps.boards.importBoards({ hubId, entries: settled.map((entry, index) => importEntryOf(entry, boards[index]!)) });
    const outcomes: WorkflowImportOutcome[] = imported.outcomes.map(outcome => ({
      name: outcome.name, status: outcome.status,
      ...('boardId' in outcome ? { boardId: outcome.boardId } : {}),
      ...('reason' in outcome ? { reason: outcome.reason, code: outcome.code } : {}),
    }));
    const boardDestinations = new Map<string, BoardDestination | null>();
    manifest.boards.forEach((board, index) => {
      const outcome = imported.outcomes[index];
      boardDestinations.set(board.boardId, outcome !== undefined && (outcome.status === 'created' || outcome.status === 'replaced') ? { id: outcome.boardId, name: outcome.name } : null);
    });

    // (3) Revision logs of the boards this import created. A replaced board keeps its own history.
    for (const [index, board] of manifest.boards.entries()) {
      const outcome = imported.outcomes[index];
      if (outcome === undefined || outcome.status !== 'created' || !reader.has(boardRevisionsEntry(board.boardId))) continue;
      try {
        const archived = await readJson(reader, boardRevisionsEntry(board.boardId), 'revision log') as Partial<ArchivedRevisionLog>;
        const log = decodeRevisionLog(archived.log);
        if (log !== undefined) await deps.revisionsStore.save({ ...log, hubId, boardId: outcome.boardId });
      } catch (error) { report(error); }
    }

    const context: ApplyContext = { deps, hubId, reader, manifest, boardDestinations, projectIdByKey };

    // (4) Tasks, each on its own.
    const boardMap = new Map<string, string | null>([...boardDestinations].map(([key, value]) => [key, value === null ? null : value.id]));
    const classified = classifyTasks(deps.hubs.requireHub(hubId), manifest.tasks, boardMap, ignored, deps.hubs.allTaskIds?.() ?? new Set());
    const taskOutcomes: TransferTaskOutcome[] = [];
    let finished = 0;
    for (const [index, item] of manifest.tasks.entries()) {
      const classification = classified[index]!;
      const sourceBoard = manifest.boards.find(board => board.boardId === item.boardId)?.name ?? item.boardId;
      const boardName = boardDestinations.get(item.boardId)?.name ?? sourceBoard;
      let outcome: TransferTaskOutcome;
      const failedAdoption = adoptionFailures.get(item.projectKey);
      if (classification.verdict !== 'import') outcome = skippedTask(item, boardName, classification);
      else if (failedAdoption !== undefined) outcome = { taskId: item.taskId, title: item.title, boardName, status: 'skipped', reason: failedAdoption, conversations: 0, worktree: false };
      else outcome = await importTask(context, item, classification, boardName);
      taskOutcomes.push(outcome);
      finished += 1;
      if (request.progressId !== undefined) deps.progress?.advance(request.progressId, { phase: 'applying', done: finished, total: manifest.tasks.length });
    }

    // (5) Schedules, disabled.
    const schedules = await importSchedules(context, sidecars, ignored, adoptionFailures);
    // (6) Plans last.
    const plans = await importPlans(context, sidecars);

    return {
      hubId, outcomes, tasks: taskOutcomes, schedules, plans, adoptedProjects,
      ...(imported.cleanupFailure === undefined ? {} : { cleanupFailure: imported.cleanupFailure }),
    };
  }

  /**
   * Refuse an archive whose declared contents cannot fit before the first byte is written.
   *
   * Every entry is under the per-entry bound, but a highly compressible archive can declare many of them and
   * fill the disk halfway through an import. The sizes are read from the central directory, so this costs nothing.
   */
  async function assertSpaceFor(reader: ZipArchiveReader): Promise<void> {
    if (deps.uploads.freeBytes === undefined) return;
    const free = await deps.uploads.freeBytes();
    if (free === undefined) return;
    const needed = reader.entries.reduce((sum, entry) => sum + entry.size, 0);
    if (needed + IMPORT_FREE_MARGIN_BYTES > free) {
      refuse('TRANSFER_NO_SPACE', 'The archive holds ' + String(needed) + ' bytes once unpacked but only ' + String(free) + ' bytes are free, with ' + String(IMPORT_FREE_MARGIN_BYTES) + ' kept in reserve. Free some disk space and try again; nothing was imported.', { needed, free });
    }
  }

  function skippedTask(item: ManifestTask, boardName: string, classification: TaskClassification): TransferTaskOutcome {
    return { taskId: item.taskId, title: item.title, boardName, status: 'skipped', ...(classification.reason === null ? {} : { reason: classification.reason }), conversations: 0, worktree: false };
  }

  /** The archived record of one task, checked for the shape the importer relies on. */
  async function readTaskPayload(reader: ZipArchiveReader, item: ManifestTask): Promise<ArchivedTaskPayload> {
    const value = await readJson(reader, taskEntry(item.taskId), 'task');
    if (!isRecord(value) || !isRecord(value.task) || !Array.isArray(value.notes) || !Array.isArray(value.sessions)) {
      refuse('TRANSFER_INVALID_DOCUMENT', 'The task record of "' + item.title + '" is not valid.', { entry: taskEntry(item.taskId) });
    }
    if (value.task.id !== item.taskId) refuse('TRANSFER_INVALID_DOCUMENT', 'The task record of "' + item.title + '" carries another task identifier.', { entry: taskEntry(item.taskId) });
    const sessions = (value.sessions as unknown[]).map(entry => {
      if (!isRecord(entry) || !isDomainId(entry.sessionId) || !(entry.parentSessionId === null || entry.parentSessionId === undefined || typeof entry.parentSessionId === 'string')) {
        return refuse('TRANSFER_INVALID_DOCUMENT', 'The conversation list of "' + item.title + '" is not valid.', { entry: taskEntry(item.taskId) });
      }
      return { sessionId: entry.sessionId, parentSessionId: (entry.parentSessionId as string | null | undefined) ?? null };
    });
    if (new Set(sessions.map(entry => entry.sessionId)).size !== sessions.length) refuse('TRANSFER_INVALID_DOCUMENT', 'The conversation list of "' + item.title + '" repeats a conversation.');
    let branch: ArchivedTaskPayload['branch'] = null;
    if (value.branch !== null && value.branch !== undefined) {
      const raw = value.branch;
      if (!isRecord(raw) || typeof raw.name !== 'string' || typeof raw.tip !== 'string' || typeof raw.bundled !== 'boolean' || !(raw.base === null || typeof raw.base === 'string')) {
        return refuse('TRANSFER_INVALID_DOCUMENT', 'The branch record of "' + item.title + '" is not valid.', { entry: taskEntry(item.taskId) });
      }
      // The name and the commit ids end up as Git arguments, so the record is refused here when they cannot be.
      const unsafe = branchNameProblem(raw.name) ?? (isCommitId(raw.tip) ? null : 'the commit id is not a commit id') ?? (raw.base === null || isCommitId(raw.base) ? null : 'the base commit id is not a commit id');
      if (unsafe !== null) return refuse('TRANSFER_INVALID_DOCUMENT', 'The branch record of "' + item.title + '" is not valid: ' + unsafe + '.', { entry: taskEntry(item.taskId) });
      branch = { name: raw.name, tip: raw.tip, base: raw.base as string | null, bundled: raw.bundled };
    }
    return { task: value.task, notes: value.notes as unknown[], sessions, branch };
  }

  async function importTask(c: ApplyContext, item: ManifestTask, classification: TaskClassification, boardName: string): Promise<TransferTaskOutcome> {
    const taskId = item.taskId;
    const base = { taskId, title: item.title, boardName };
    const written = { attachments: [] as TaskAttachment[], questionSessions: [] as string[], answerFiles: [] as Array<{ owner: string; attachment: TaskAttachment }>, committed: false, noteIds: [] as string[] };
    const removeFiles = async (): Promise<void> => {
      for (const { owner, attachment } of written.answerFiles) await deps.questions.answerFiles.remove(owner, attachment).catch(report);
      for (const sessionId of written.questionSessions) {
        await deps.questions.projections.remove(sessionId).catch(report);
        await deps.questions.drafts.remove(sessionId).catch(report);
        await deps.questions.revisions.remove(sessionId).catch(report);
      }
      for (const attachment of written.attachments) await deps.attachments.remove(taskId, attachment).catch(report);
    };
    const removeFromHub = async (): Promise<void> => {
      if (!written.committed) return;
      const noteIds = new Set(written.noteIds);
      await deps.hubs.hub(c.hubId).transact(draft => {
        draft.tasks = draft.tasks.filter(task => task.id !== taskId);
        draft.notes = draft.notes.filter(note => !noteIds.has(note.id));
      }).catch(report);
    };
    // Every conversation whose restore was started: the one that failed may hold a partial log, and nothing here can remove it.
    const startedSessions: string[] = [];
    try {
      const payload = await readTaskPayload(c.reader, item);
      const hub = deps.hubs.requireHub(c.hubId);
      if (hub.tasks.some(task => task.id === taskId)) return { ...base, status: 'skipped', reason: 'The task already exists in this Hub; it was left unchanged.', conversations: 0, worktree: false };
      const destinationBoard = classification.boardId!;
      const projectId = c.projectIdByKey.get(item.projectKey);
      const project = projectId === undefined ? undefined : hub.projects.find(candidate => candidate.id === projectId);
      if (project === undefined || project.projectPath === undefined) refuse('TRANSFER_PROJECT_MISSING', 'The project of this task has no folder in this Hub.');
      const cwd = project.projectPath;

      // Preflight: everything that can be checked before the first write.
      const archivedSessions = c.manifest.categories.conversations ? payload.sessions : [];
      // A conversation that already exists here is left exactly as it is: deleting a task only archives its
      // conversations, so restoring a deleted task meets them again. They are never replaced, and they are not
      // attached to the imported task either, because nothing proves they are the same log. The task still lands.
      const sessions: Array<(typeof archivedSessions)[number]> = [];
      const leftAlone: string[] = [];
      for (const session of archivedSessions) {
        if (!c.reader.has(taskSessionEntry(taskId, session.sessionId))) refuse('TRANSFER_INVALID_DOCUMENT', 'The archive has no log for conversation "' + session.sessionId + '".', { entry: taskSessionEntry(taskId, session.sessionId) });
        if (await deps.sessions.exists(session.sessionId)) leftAlone.push(session.sessionId);
        else sessions.push(session);
      }
      const attachments: TaskAttachment[] = c.manifest.categories.attachments
        ? (Array.isArray(payload.task && (payload.task as Record<string, unknown>).attachments) ? (payload.task as { attachments: unknown[] }).attachments : []).map(entry => taskAttachment.parse(entry) as TaskAttachment)
        : [];
      for (const attachment of attachments) {
        if (!c.reader.has(taskAttachmentEntry(taskId, attachment.id))) refuse('TRANSFER_INVALID_DOCUMENT', 'The archive has no bytes for attachment "' + attachment.name + '".', { entry: taskAttachmentEntry(taskId, attachment.id) });
      }
      const questionStates = new Map<string, ArchivedQuestionState>();
      for (const session of sessions) {
        const name = taskQuestionsEntry(taskId, session.sessionId);
        if (!c.reader.has(name)) continue;
        const state = await readJson(c.reader, name, 'question state');
        if (!isRecord(state)) refuse('TRANSFER_INVALID_DOCUMENT', 'The question state of conversation "' + session.sessionId + '" is not valid.', { entry: name });
        const files = Array.isArray(state.answerFiles) ? state.answerFiles : [];
        for (const file of files) {
          if (!isRecord(file) || !isDomainId(file.id) || typeof file.name !== 'string' || typeof file.bytes !== 'number') refuse('TRANSFER_INVALID_DOCUMENT', 'The answer files of conversation "' + session.sessionId + '" are not valid.', { entry: name });
          if (!c.reader.has(taskAnswerFileEntry(taskId, session.sessionId, file.id as string))) refuse('TRANSFER_INVALID_DOCUMENT', 'The archive has no bytes for answer file "' + String(file.name) + '".');
        }
        questionStates.set(session.sessionId, { projection: state.projection ?? null, drafts: state.drafts ?? null, revisions: state.revisions ?? null, answerFiles: files as ArchivedQuestionState['answerFiles'] });
      }

      // Removable writes first: attachments, question state, answer files.
      for (const attachment of attachments) {
        const stream = c.reader.openEntry(taskAttachmentEntry(taskId, attachment.id));
        try { await deps.attachments.storeStream(taskId, attachment, stream); written.attachments.push(attachment); }
        finally { stream.destroy(); }
      }
      for (const [sessionId, state] of questionStates) {
        written.questionSessions.push(sessionId);
        if (isRecord(state.projection)) await deps.questions.projections.save(sessionId, { ...state.projection, sessionId } as never);
        if (isRecord(state.drafts)) await deps.questions.drafts.save(sessionId, { ...state.drafts, sessionId } as never);
        if (isRecord(state.revisions)) await deps.questions.revisions.save(sessionId, { ...state.revisions, sessionId } as never);
        for (const file of state.answerFiles) {
          const attachment: TaskAttachment = { id: file.id, name: file.name, bytes: file.bytes, origin: 'upload' };
          const stream = c.reader.openEntry(taskAnswerFileEntry(taskId, sessionId, file.id));
          try { await deps.questions.answerFiles.storeStream(sessionId, attachment, stream); written.answerFiles.push({ owner: sessionId, attachment }); }
          finally { stream.destroy(); }
        }
      }

      // The single Hub write: the task and its notes.
      const sessionIds = sessions.map(session => session.sessionId);
      const neutralInput = { boardId: destinationBoard, projectId: project.id, effectiveCwd: cwd, sessionIds, keepAttachments: c.manifest.categories.attachments };
      const rawNotes = payload.notes as Note[];
      const committed = await deps.hubs.hub(c.hubId).transact(draft => {
        if (draft.tasks.some(task => task.id === taskId)) throw new KanbanError('TRANSFER_TASK_EXISTS', 'The task already exists in this Hub; it was left unchanged.');
        draft.tasks.push(neutralizeTask(payload.task as HubTask, neutralInput));
        const carried = remapNotes(taskId, rawNotes, new Set(draft.notes.map(note => note.id)));
        draft.notes.push(...carried.notes);
        return { noteIds: carried.notes.map(note => note.id), conflicts: carried.conflicts.length };
      });
      written.committed = true;
      written.noteIds = committed.noteIds;

      // Conversations, restored closed. They cannot be removed through the API, so they come after the Hub write.
      try {
        for (const session of sessions) {
          const stream = c.reader.openEntry(taskSessionEntry(taskId, session.sessionId));
          startedSessions.push(session.sessionId);
          try {
            await restoreSession(deps.sessions, stream, { sessionId: session.sessionId, rewriteHeader: (header: SessionHeader) => ({ ...header, cwd }), ...(deps.timer === undefined ? {} : { timer: deps.timer }) });
          } finally { stream.destroy(); }
        }
      } catch (error) {
        await removeFromHub();
        await removeFiles();
        throw error;
      }

      const branch = await restoreTaskBranch(c, item, payload, project.id, sessionIds);
      const remarks: string[] = [];
      if (committed.conflicts > 0) remarks.push(String(committed.conflicts) + ' note' + (committed.conflicts === 1 ? ' was' : 's were') + ' not imported because their identifiers already exist.');
      if (leftAlone.length > 0) remarks.push(String(leftAlone.length) + ' conversation' + (leftAlone.length === 1 ? '' : 's') + ' already exist' + (leftAlone.length === 1 ? 's' : '') + ' in this installation (a deleted task leaves its conversations archived) and ' + (leftAlone.length === 1 ? 'was' : 'were') + ' left as ' + (leftAlone.length === 1 ? 'it is' : 'they are') + ', not replaced and not attached: ' + leftAlone.join(', ') + '.');
      return { ...base, status: 'imported', ...(remarks.length === 0 ? {} : { reason: remarks.join(' ') }), conversations: sessionIds.length, branch: branch.branch, worktree: branch.worktree };
    } catch (error) {
      if (error instanceof KanbanError && error.code === 'TRANSFER_TASK_EXISTS') {
        await removeFiles();
        return { ...base, status: 'skipped', reason: error.message, conversations: 0, worktree: false };
      }
      if (!written.committed) await removeFiles();
      const failure = problem(error);
      const orphans = startedSessions.length > 0 ? ' The conversation log' + (startedSessions.length === 1 ? '' : 's') + ' already written for it (' + startedSessions.join(', ') + ') stay stored, because the host cannot delete a conversation, and the last one may be incomplete; importing again leaves ' + (startedSessions.length === 1 ? 'it' : 'them') + ' as ' + (startedSessions.length === 1 ? 'it is' : 'they are') + ' instead of replacing ' + (startedSessions.length === 1 ? 'it' : 'them') + '.' : '';
      return { ...base, status: 'failed', reason: reasonOf(error) + orphans, code: failure.code, conversations: 0, worktree: false };
    }
  }

  /** Recreate the task's branch from its bundle and bind a worktree to it; never fails the task. */
  async function restoreTaskBranch(c: ApplyContext, item: ManifestTask, payload: ArchivedTaskPayload, projectId: string, sessionIds: readonly string[]): Promise<{ branch: NonNullable<TransferTaskOutcome['branch']>; worktree: boolean }> {
    const archived = payload.branch;
    if (archived === null || !c.manifest.categories.code) return { branch: { status: 'none' }, worktree: false };
    const taskId = item.taskId;
    let file: string | null = null;
    try {
      const run = await deps.git.runnerFor(projectId);
      if (run === undefined) return { branch: { status: 'failed', name: archived.name, reason: 'The project is not a Git repository, so the branch "' + archived.name + '" was not restored.' }, worktree: false };
      if (archived.bundled) {
        if (!c.reader.has(taskBundleEntry(taskId))) return { branch: { status: 'failed', name: archived.name, reason: 'The archive carries no bundle for branch "' + archived.name + '".' }, worktree: false };
        await mkdir(deps.scratchDir, { recursive: true, mode: 0o700 });
        file = path.join(deps.scratchDir, taskId + '-' + ids() + '.bundle');
        await pipeline(c.reader.openEntry(taskBundleEntry(taskId)), createWriteStream(file, { mode: 0o600 }));
      }
      const restored: BranchRestore = await restoreBranch({ run, branch: archived, file });
      if (restored.status === 'kept' || restored.status === 'failed') return { branch: { status: restored.status as TransferBranchStatus, name: restored.name, reason: redactPaths(restored.reason) }, worktree: false };
      const branch = { status: restored.status as TransferBranchStatus, name: restored.name };
      try {
        const created = await deps.git.createWorktree(taskId, { branch: restored.name });
        await deps.hubs.hub(c.hubId).transact(draft => {
          const task = draft.tasks.find(candidate => candidate.id === taskId);
          if (task === undefined) throw new KanbanError('TASK_NOT_FOUND', 'The task no longer exists.');
          task.worktree = { path: created.path, branch: restored.name, owned: created.owned ?? true, status: 'ready' };
          task.effectiveCwd = created.effectiveCwd ?? created.path;
        });
        try { await deps.onWorktreeReady?.(taskId, created.path, sessionIds); }
        catch (error) { report(error); return { branch: { ...branch, reason: 'The checkout was created, but the conversations could not be pointed at it: ' + reasonOf(error) }, worktree: true }; }
        return { branch, worktree: true };
      } catch (error) {
        return { branch: { ...branch, reason: 'The branch was restored, but its checkout could not be created: ' + reasonOf(error) }, worktree: false };
      }
    } catch (error) {
      return { branch: { status: 'failed', name: archived.name, reason: reasonOf(error) }, worktree: false };
    } finally {
      if (file !== null) await rm(file, { force: true }).catch(() => undefined);
    }
  }

  async function importSchedules(c: ApplyContext, sidecars: Sidecars, ignored: ReadonlySet<string>, adoptionFailures: ReadonlyMap<string, string>): Promise<TransferItemOutcome[]> {
    const results: TransferItemOutcome[] = [];
    for (const raw of sidecars.schedules) {
      if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.projectId !== 'string') {
        results.push({ id: isRecord(raw) && typeof raw.id === 'string' ? raw.id : '(unknown)', title: isRecord(raw) && typeof raw.title === 'string' ? raw.title : '(unknown)', status: 'failed', reason: 'The schedule record is not valid.' });
        continue;
      }
      const id = raw.id;
      const title = typeof raw.title === 'string' ? raw.title : id;
      const key = sidecars.keyBySourceProjectId.get(raw.projectId);
      if (key === undefined) { results.push({ id, title, status: 'skipped', reason: 'Its project is not in the archive.' }); continue; }
      if (ignored.has(key)) { results.push({ id, title, status: 'skipped', reason: 'Its project was ignored in the project mapping.' }); continue; }
      const adoption = adoptionFailures.get(key);
      if (adoption !== undefined) { results.push({ id, title, status: 'skipped', reason: adoption }); continue; }
      const projectId = c.projectIdByKey.get(key);
      if (projectId === undefined) { results.push({ id, title, status: 'skipped', reason: 'Its project has no destination in this Hub.' }); continue; }
      try {
        const outcome = await deps.hubs.hub(c.hubId).transact(draft => {
          if ((draft.schedules ?? []).some(schedule => schedule.id === id)) return 'exists' as const;
          draft.schedules = [...(draft.schedules ?? []), { ...(raw as unknown as HubSchedule), projectId, enabled: false }];
          return 'created' as const;
        });
        results.push(outcome === 'exists' ? { id, title, status: 'skipped', reason: 'A schedule with this identifier already exists in this Hub; it was left unchanged.' } : { id, title, status: 'imported' });
      } catch (error) { results.push({ id, title, status: 'failed', reason: reasonOf(error) }); }
    }
    return results;
  }

  async function importPlans(c: ApplyContext, sidecars: Sidecars): Promise<TransferItemOutcome[]> {
    if (c.manifest.planCount === 0 || !c.reader.has(COORDINATION_ENTRY)) return [];
    const archived = await readJson(c.reader, COORDINATION_ENTRY, 'coordination') as Partial<ArchivedCoordination>;
    const plans = Array.isArray(archived.plans) ? archived.plans as CoordinationPlan[] : [];
    const entries = Array.isArray(archived.entries) ? archived.entries as CoordinationEntryFact[] : [];
    const releases = Array.isArray(archived.releases) ? archived.releases as CoordinationRelease[] : [];
    const results: TransferItemOutcome[] = [];
    for (const plan of plans) {
      if (!isRecord(plan) || typeof plan.id !== 'string' || !Array.isArray(plan.members)) { results.push({ id: '(unknown)', title: '(unknown)', status: 'failed', reason: 'The plan record is not valid.' }); continue; }
      const hub = deps.hubs.requireHub(c.hubId);
      const title = hub.tasks.find(task => task.id === plan.ownerTaskId)?.title ?? plan.id;
      const skip = (reason: string): void => { results.push({ id: plan.id, title, status: 'skipped', reason }); };
      if ((hub.coordination?.plans ?? []).some(existing => existing.id === plan.id)) { skip('A plan with this identifier already exists in this Hub; it was left unchanged.'); continue; }
      const board = c.boardDestinations.get(plan.boardId);
      if (board === undefined || board === null) { skip('The board of this plan was not imported.'); continue; }
      const key = sidecars.keyBySourceProjectId.get(plan.projectId);
      const projectId = key === undefined ? undefined : c.projectIdByKey.get(key);
      if (projectId === undefined) { skip('The project of this plan has no destination in this Hub.'); continue; }
      const present = new Set(hub.tasks.map(task => task.id));
      const missing = [plan.ownerTaskId, ...plan.members, ...plan.gates.map(gate => gate.taskId)].find(taskId => !present.has(taskId));
      if (missing !== undefined) { skip('The card ' + missing + ' of this plan is not in this Hub.'); continue; }
      // A plan arrives inert: it keeps its gates, but nothing wakes or halts a card until a person starts it.
      const { halts: _halts, ...rest } = plan;
      const carried: CoordinationPlan = { ...rest, boardId: board.id, projectId, state: plan.state === 'active' ? 'stopped' : plan.state };
      const members = new Set(plan.members);
      try {
        await deps.hubs.hub(c.hubId).transact(draft => {
          const coordination = draft.coordination ?? { plans: [], entries: [], releases: [] };
          const knownEntries = new Set(coordination.entries.map(entry => entry.entryId));
          const knownReleases = new Set(coordination.releases.map(release => release.id));
          coordination.plans.push(carried);
          for (const entry of entries) if (members.has(entry.taskId) && present.has(entry.taskId) && !knownEntries.has(entry.entryId)) coordination.entries.push(entry);
          for (const release of releases) if (release.planId === plan.id && !knownReleases.has(release.id)) coordination.releases.push(release);
          draft.coordination = coordination;
        });
        results.push({ id: plan.id, title, status: 'imported' });
      } catch (error) { results.push({ id: plan.id, title, status: 'failed', reason: reasonOf(error) }); }
    }
    return results;
  }

  return { read, apply };
}
