import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { KanbanError } from '../../shared/errors.js';
import { encodeRevisionLog, type BoardRevisionLog } from '../../domain/revisions/log.js';
import { parseWorkflow } from '../../domain/workflow.js';
import {
  ARCHIVE_FORMAT, ARCHIVE_VERSION, COORDINATION_ENTRY, MANIFEST_ENTRY, PROJECTS_ENTRY, SCHEDULES_ENTRY, TRAILER_ENTRY,
  boardRevisionsEntry, parseManifest, serializeManifest, taskAnswerFileEntry, taskAttachmentEntry, taskBundleEntry, taskEntry, taskQuestionsEntry, taskSessionEntry,
  type ArchiveManifest, type ArchivedCoordination, type ArchivedProjects, type ArchivedQuestionState, type ArchivedRevisionLog, type ArchivedSchedules, type ArchivedTaskPayload, type ArchiveTrailer,
} from '../../domain/workflow-transfer/archive-format.js';
import { estimateTransfer, neededProjects, notesOfTask, planOmissions, schedulesOfProjects, tasksOfSelection, type TransferSizing } from '../../domain/workflow-transfer/selection.js';
import type {
  Board, HubState, HubTask, Note, Project, TaskAttachment, TransferActiveReason, TransferActiveTask, TransferBoardSelection, TransferCategories, TransferDirtyTask, TransferOmittedPlan,
  TransferPrepareResult, TransferPreparedBoard, WorkflowExportAdvisory,
} from '../../shared/types.js';
import type { TransferExportQuery } from '../../shared/transfer-routes.js';
import { taskActivityReasons, type ConversationActivityPort } from './activity.js';
import { exportBranch, type ExportedBranch, type GitRunner } from './git-bundles.js';
import type { TransferProgressRegistry } from './progress.js';
import type { TransferService } from './service.js';
import { sessionLines, type SessionCopyPersistence, type SliceTimer } from './sessions.js';
import { ZipArchiveWriter } from './zip.js';

/**
 * The export half of Hub transfer: validate a selection, report what it would do,
 * and stream the archive.
 *
 * Every dependency is a narrow port, so tests supply fakes and the host wires the
 * real stores. Preparation writes nothing. An export runs its gates (active tasks,
 * uncommitted checkouts) before it returns the stream, so a refusal is an ordinary
 * request error and never a half-written body; after that the archive is produced
 * by a pipeline that revalidates every task around its reads and aborts the output,
 * leaving no trailer and no central directory, when anything changed.
 */

/** One draft answer file a conversation holds. */
export interface AnswerFileInfo { readonly id: string; readonly name: string; readonly bytes: number }

/** One conversation's question state sources. A store's load may be synchronous. */
export interface ExportQuestionPorts {
  readonly projections: { load(sessionId: string): unknown };
  readonly drafts: { load(sessionId: string): unknown };
  readonly revisions: { load(sessionId: string): unknown };
  listAnswerFiles(sessionId: string): Promise<readonly AnswerFileInfo[]>;
  openAnswerFile(sessionId: string, fileId: string): Promise<Readable>;
}

/** What the exporter needs from the outside world. */
export interface TransferExportDeps {
  readonly hubs: { requireHub(hubId: string): HubState };
  /** The conversation activity check shared with the gate. */
  readonly sessions: ConversationActivityPort;
  /** Session persistence: paged reads for the copy and `stat` for sizes and the change check. */
  readonly persistence: SessionCopyPersistence;
  /**
   * The closed set of descendants (subagents, recursively) of the given conversations.
   * The host wires it from `SessionPort.topology().lineage`; each row names one session
   * and its parent.
   */
  lineageOf(sessionIds: readonly string[]): Promise<ReadonlyArray<{ readonly sessionId: string; readonly parentSessionId: string | null }>>;
  readonly git: {
    /** A runner in the project's repository, or undefined when the project has none. */
    runnerFor(projectId: string): Promise<GitRunner | undefined>;
    /** Whether the task's checkout has uncommitted changes. */
    isDirty(taskId: string): Promise<boolean>;
    /** The project's default branch, the base a bundle is relative to. */
    defaultBranch(projectId: string): Promise<string | null> | string | null;
  };
  readonly attachments: { openRead(taskId: string, attachment: TaskAttachment): Promise<Readable> };
  readonly questions: ExportQuestionPorts;
  readonly revisions: { load(boardId: string): Promise<BoardRevisionLog | undefined> };
  /** An absolute temporary directory for bundle files; every file is removed after its task. */
  readonly scratchDir: string;
  readonly progress: TransferProgressRegistry;
  /** Records the duration of each synchronous slice of a session log, for the host work metrics. */
  readonly timer?: SliceTimer;
  /** The clock, used only for the suggested file name; the archive carries no time. */
  readonly now?: () => Date;
  /** A unique identifier source for the scratch directory of one export. */
  readonly ids?: () => string;
}

/** The two exporting methods of the transfer service. */
export type TransferExporter = Pick<TransferService, 'prepare' | 'openExport'>;

const CONCURRENCY = 8;
const REASON_LABEL: Record<TransferActiveReason, string> = {
  turn: 'running a turn', subagent: 'running a subagent', job: 'running a background job', 'checkout-operation': 'running a checkout operation',
  'pending-transition': 'waiting on a pending transition', scripted: 'running a scripted stage', 'first-start': 'waiting for its first start',
  'held-message': 'holding a message for a later stage', 'held-entry': 'held back by a Coordination Plan',
};

/** Map with bounded concurrency, preserving order. */
async function mapLimit<T, R>(items: readonly T[], limit: number, work: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const lane = async (): Promise<void> => {
    for (;;) {
      const index = next; next += 1;
      if (index >= items.length) return;
      results[index] = await work(items[index]!, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return results;
}

/** The stage identities of one board as the archive carries them. */
function identitiesOf(board: Board): Record<string, string> | null {
  const authored = Object.fromEntries(board.workflow.columns.flatMap(column => (column.key === undefined ? [] : [[column.id, column.key]])));
  const merged = { ...authored, ...board.localStageIdentities };
  return Object.keys(merged).length === 0 ? null : merged;
}

/** The scripted stages of one board whose program is an external file reference. */
function externalSources(board: Board): string[] {
  try { return parseWorkflow(board.workflowYaml).columns.flatMap(column => (column.scripted?.file === undefined ? [] : [column.name + ' reads ' + column.scripted.file])); }
  catch { return []; }
}

/** The file name one export suggests: names the Hub and the day, nothing machine-specific. */
function suggestedFileName(hubName: string, now: Date): string {
  const slug = hubName.trim().toLocaleLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'hub';
  return 'kanban-hub-' + slug + '-' + now.toISOString().slice(0, 10) + '.zip';
}

/** One conversation to export, with the facts the manifest and the change check need. */
interface PlannedSession { readonly sessionId: string; readonly parentSessionId: string | null; readonly eventCount: number | undefined; readonly sizeBytes: number }

/** One task to export, with everything decided before the first byte is written. */
interface PlannedTask {
  readonly task: HubTask;
  readonly boardName: string;
  readonly project: Project;
  readonly sessions: readonly PlannedSession[];
  /** The task's branch when it exists in its repository and code is exported; otherwise null. */
  readonly branch: string | null;
  /** The estimated bundle size; 0 when it was not asked for or Git could not say. */
  readonly bundleBytes: number;
  /** The task identity the export compares against: its record, notes, and conversation event counts. */
  readonly baseline: string;
}

const fingerprint = (task: HubTask, notes: readonly Note[], counts: ReadonlyArray<number | undefined>): string => JSON.stringify([task, notes, counts]);

/** Order the board selections as the Hub orders its boards, so equal choices give equal archives. */
function validateSelection(hub: HubState, boards: readonly TransferBoardSelection[]): TransferBoardSelection[] {
  if (boards.length === 0) throw new KanbanError('TRANSFER_NOTHING_SELECTED', 'Select at least one board to export.');
  const levels = new Map<string, TransferBoardSelection['level']>();
  for (const selection of boards) {
    if (!hub.boards.some(board => board.id === selection.boardId)) throw new KanbanError('BOARD_NOT_FOUND', 'Board "' + selection.boardId + '" does not exist in this Hub.', { boardId: selection.boardId });
    if (levels.has(selection.boardId)) throw new KanbanError('INVALID_INPUT', 'Board "' + selection.boardId + '" is selected twice.', { boardId: selection.boardId });
    levels.set(selection.boardId, selection.level);
  }
  return hub.boards.filter(board => levels.has(board.id)).map(board => ({ boardId: board.id, level: levels.get(board.id)! }));
}

/** Create the exporter over its ports. */
export function createTransferExporter(deps: TransferExportDeps): TransferExporter {
  const now = deps.now ?? (() => new Date());
  const newId = deps.ids ?? randomUUID;

  async function activeTasks(hub: HubState, tasks: readonly HubTask[]): Promise<TransferActiveTask[]> {
    const checked = await mapLimit(tasks, CONCURRENCY, async task => ({ task, reasons: await taskActivityReasons(task, deps.sessions) }));
    const boardName = (boardId: string): string => hub.boards.find(board => board.id === boardId)?.name ?? boardId;
    return checked.filter(item => item.reasons.length > 0).map(item => ({ taskId: item.task.id, title: item.task.title, boardName: boardName(item.task.boardId), reasons: item.reasons }));
  }

  async function dirtyTasks(hub: HubState, tasks: readonly HubTask[]): Promise<TransferDirtyTask[]> {
    const withCheckout = tasks.filter(task => task.worktree !== null);
    // A checkout that cannot be inspected counts as dirty: the person confirms rather than losing changes silently.
    const flags = await mapLimit(withCheckout, CONCURRENCY, async task => { try { return await deps.git.isDirty(task.id); } catch { return true; } });
    const boardName = (boardId: string): string => hub.boards.find(board => board.id === boardId)?.name ?? boardId;
    return withCheckout.filter((_, index) => flags[index]).map(task => ({ taskId: task.id, title: task.title, boardName: boardName(task.boardId) }));
  }

  /** Resolve conversations (with subagents), sizes, branches, and change baselines for every task. */
  async function planTasks(hub: HubState, tasks: readonly HubTask[], categories: TransferCategories, estimateBundles: boolean): Promise<PlannedTask[]> {
    const rootsOf = (task: HubTask): string[] => [...new Set([...task.sessionIds, ...task.closedSessionIds])];
    const parentOf = new Map<string, string | null>();
    const childrenOf = new Map<string, string[]>();
    if (categories.conversations) {
      const roots = [...new Set(tasks.flatMap(rootsOf))];
      const rows = roots.length === 0 ? [] : await deps.lineageOf(roots);
      for (const row of rows) {
        parentOf.set(row.sessionId, row.parentSessionId);
        if (row.parentSessionId !== null) childrenOf.set(row.parentSessionId, [...(childrenOf.get(row.parentSessionId) ?? []), row.sessionId]);
      }
    }
    const orderedOf = (task: HubTask): string[] => {
      if (!categories.conversations) return [];
      const roots = rootsOf(task);
      const seen = new Set(roots);
      const descendants: string[] = [];
      const queue = [...roots];
      while (queue.length > 0) {
        for (const child of childrenOf.get(queue.shift()!) ?? []) {
          if (seen.has(child)) continue;
          seen.add(child); descendants.push(child); queue.push(child);
        }
      }
      return [...roots, ...descendants.sort()];
    };
    const ordered = tasks.map(orderedOf);
    const stats = new Map<string, { eventCount?: number; sizeBytes?: number } | undefined>();
    const unique = [...new Set(ordered.flat())];
    await mapLimit(unique, CONCURRENCY, async id => { stats.set(id, await deps.persistence.stat(id)); });
    const boardName = (boardId: string): string => hub.boards.find(board => board.id === boardId)?.name ?? boardId;
    return mapLimit(tasks, CONCURRENCY, async (task, index): Promise<PlannedTask> => {
      const project = hub.projects.find(candidate => candidate.id === task.projectId);
      if (project === undefined) throw new KanbanError('TRANSFER_FAILED', 'Task "' + task.title + '" belongs to a project this Hub no longer holds.', { taskId: task.id });
      const members = new Set(ordered[index]);
      const sessions: PlannedSession[] = ordered[index]!.filter(id => stats.get(id) !== undefined).map(sessionId => {
        const parent = parentOf.get(sessionId) ?? null;
        const stat = stats.get(sessionId)!;
        return { sessionId, parentSessionId: parent !== null && members.has(parent) ? parent : null, eventCount: stat.eventCount, sizeBytes: stat.sizeBytes ?? 0 };
      });
      let branch: string | null = null;
      let bundleBytes = 0;
      if (categories.code && task.worktree !== null && project.gitRootPath !== undefined) {
        const runner = await deps.git.runnerFor(project.id);
        if (runner !== undefined) {
          const exists = await runner(['rev-parse', '--verify', '--quiet', 'refs/heads/' + task.worktree.branch + '^{commit}']);
          if (exists.exitCode === 0) {
            branch = task.worktree.branch;
            // The size estimate counts the objects the branch holds beyond the default branch, as Git
            // measures them on disk (rev-list --disk-usage, Git 2.31 or newer). A bundle is about that
            // size or smaller, so this is a conservative figure. When Git cannot say, the estimate is 0.
            if (estimateBundles) bundleBytes = await bundleEstimate(runner, branch, await deps.git.defaultBranch(project.id));
          }
        }
      }
      const notes = notesOfTask(hub, task.id);
      return { task, boardName: boardName(task.boardId), project, sessions, branch, bundleBytes, baseline: fingerprint(task, notes, sessions.map(session => session.eventCount)) };
    });
  }

  async function bundleEstimate(runner: GitRunner, branch: string, base: string | null): Promise<number> {
    const ref = 'refs/heads/' + branch;
    const attempts: string[][] = base === null ? [] : [['rev-list', '--objects', '--disk-usage', ref, '--not', base]];
    attempts.push(['rev-list', '--objects', '--disk-usage', ref]);
    for (const args of attempts) {
      try {
        const result = await runner(args);
        const bytes = Number.parseInt(result.stdout.trim(), 10);
        if (result.exitCode === 0 && Number.isFinite(bytes) && bytes >= 0) return bytes;
      } catch { /* try the next form */ }
    }
    return 0;
  }

  async function advisoriesOf(hub: HubState, boards: readonly TransferBoardSelection[]): Promise<WorkflowExportAdvisory[]> {
    const chosen = new Set(boards.map(board => board.boardId));
    const advisories: WorkflowExportAdvisory[] = [];
    for (const board of hub.boards) {
      if (!chosen.has(board.id)) continue;
      for (const detail of externalSources(board)) advisories.push({ boardName: board.name, reason: 'external-script-source', detail });
    }
    return advisories;
  }

  /** The plans an export leaves out, limited to plans that touch a selected board. */
  function omittedFor(hub: HubState, boards: readonly TransferBoardSelection[]): TransferOmittedPlan[] {
    const chosen = new Set(boards.map(board => board.boardId));
    const taskBoard = new Map(hub.tasks.map(task => [task.id, task.boardId]));
    const touched = new Set((hub.coordination?.plans ?? []).filter(plan => chosen.has(plan.boardId) || plan.members.some(member => chosen.has(taskBoard.get(member) ?? ''))).map(plan => plan.id));
    return planOmissions(hub, boards).omitted.filter(item => touched.has(item.planId));
  }

  async function prepare(request: Parameters<TransferExporter['prepare']>[0]): Promise<TransferPrepareResult> {
    const hub = deps.hubs.requireHub(request.hubId);
    const boards = validateSelection(hub, request.boards);
    const categories = request.categories;
    const tasks = tasksOfSelection(hub, boards);
    const active = await activeTasks(hub, tasks);
    const dirty = categories.code ? await dirtyTasks(hub, tasks) : [];
    const planned = await planTasks(hub, tasks, categories, true);
    const byTask = new Map(planned.map(item => [item.task.id, item]));
    const revisionBytes = new Map<string, number>();
    for (const selection of boards) {
      if (selection.level !== 'tasks') continue;
      try {
        const log = await deps.revisions.load(selection.boardId);
        if (log !== undefined) revisionBytes.set(selection.boardId, Buffer.byteLength(JSON.stringify({ log: encodeRevisionLog(log) }), 'utf8'));
      } catch { /* an unreadable log is reported when the export reads it */ }
    }
    const sessionSizes = new Map<string, number>();
    for (const item of planned) for (const session of item.sessions) sessionSizes.set(session.sessionId, session.sizeBytes);
    const sizing: TransferSizing = {
      sessionBytes: sessionId => sessionSizes.get(sessionId),
      bundleBytes: taskId => byTask.get(taskId)?.bundleBytes,
      sessionIdsOf: task => byTask.get(task.id)?.sessions.map(session => session.sessionId) ?? [],
      revisionBytes: boardId => revisionBytes.get(boardId),
    };
    const prepared: TransferPreparedBoard[] = boards.map(selection => ({
      boardId: selection.boardId, name: hub.boards.find(board => board.id === selection.boardId)!.name, level: selection.level,
      taskCount: selection.level === 'tasks' ? tasks.filter(task => task.boardId === selection.boardId).length : 0,
    }));
    return {
      hubId: hub.id, boards: prepared, active, dirty,
      estimate: estimateTransfer({ hub, boards, categories, sizing }),
      omittedPlans: omittedFor(hub, boards),
      advisories: await advisoriesOf(hub, boards),
      fileName: suggestedFileName(hub.name, now()),
    };
  }

  async function openExport(query: Parameters<TransferExporter['openExport']>[0]): Promise<{ fileName: string; stream: Readable }> {
    deps.progress.begin(query.progressId, 'preparing', 0);
    try { return await open(query); }
    catch (error) { deps.progress.fail(query.progressId, error instanceof Error ? error.message : String(error)); throw error; }
  }

  async function open(query: TransferExportQuery & { hubId: string }): Promise<{ fileName: string; stream: Readable }> {
    const hubId = query.hubId;
    const hub = deps.hubs.requireHub(hubId);
    const boards = validateSelection(hub, query.boards);
    const categories = query.categories;
    const tasks = tasksOfSelection(hub, boards);

    // The gates run before any byte exists, so a refusal is a normal request error.
    const active = await activeTasks(hub, tasks);
    if (active.length > 0) {
      throw new KanbanError('TRANSFER_ACTIVE_TASKS', String(active.length) + (active.length === 1 ? ' task is' : ' tasks are') + ' active and cannot be exported: ' + active.map(item => '"' + item.title + '" (' + item.reasons.map(reason => REASON_LABEL[reason]).join(', ') + ')').join('; ') + '.', { tasks: active });
    }
    if (categories.code && !query.confirmDirty) {
      const dirty = await dirtyTasks(hub, tasks);
      if (dirty.length > 0) {
        throw new KanbanError('TRANSFER_DIRTY_UNCONFIRMED', String(dirty.length) + (dirty.length === 1 ? ' checkout has' : ' checkouts have') + ' uncommitted changes that are not exported: ' + dirty.map(item => '"' + item.title + '"').join(', ') + '. Confirm to export without them.', { tasks: dirty });
      }
    }

    const planned = await planTasks(hub, tasks, categories, false);
    const projects = neededProjects(hub, tasks);
    const projectKey = new Map(projects.map(project => [project.projectId, project.key]));
    const coordination = planOmissions(hub, boards);
    const schedules = schedulesOfProjects(hub, projects.map(project => project.projectId));
    const carriesPlans = tasks.length > 0 && coordination.plans.length > 0;
    const advisories = await advisoriesOf(hub, boards);

    const manifest: ArchiveManifest = {
      format: ARCHIVE_FORMAT, version: ARCHIVE_VERSION,
      origin: { hubName: hub.name },
      categories: { conversations: categories.conversations, attachments: categories.attachments, code: categories.code },
      boards: boards.map(selection => {
        const board = hub.boards.find(candidate => candidate.id === selection.boardId)!;
        return {
          boardId: board.id, name: board.name, level: selection.level, workflowYaml: board.workflowYaml,
          presetMode: board.defaultPresetMode ?? null, projectKeys: board.allowedProjectKeys ?? null, stageIdentities: identitiesOf(board),
        };
      }),
      projects: projects.map(project => ({ key: project.key, name: project.name, defaultBranch: project.defaultBranch, isGit: project.isGit })),
      tasks: planned.map(item => ({
        taskId: item.task.id, boardId: item.task.boardId, projectKey: projectKey.get(item.task.projectId)!, title: item.task.title, branch: item.branch,
        conversationCount: item.sessions.length, attachmentCount: categories.attachments ? (item.task.attachments?.length ?? 0) : 0,
      })),
      scheduleCount: tasks.length > 0 ? schedules.length : 0,
      planCount: carriesPlans ? coordination.plans.length : 0,
      advisories,
      omittedPlans: omittedFor(hub, boards),
    };
    // The manifest is validated by the same parser an import uses, so a refusal happens here, before any byte.
    parseManifest(JSON.parse(serializeManifest(manifest)));
    const manifestText = serializeManifest(manifest);
    const projectsText = JSON.stringify({ projects: projects.map(project => ({ key: project.key, projectId: project.projectId })) } satisfies ArchivedProjects);
    const schedulesText = tasks.length > 0 && schedules.length > 0 ? JSON.stringify({ schedules } satisfies ArchivedSchedules) : null;
    const coordinationText = carriesPlans ? JSON.stringify({ plans: coordination.plans, entries: coordination.entries, releases: coordination.releases } satisfies ArchivedCoordination) : null;
    const revisionBoards = boards.filter(selection => selection.level === 'tasks').map(selection => selection.boardId);

    const writer = new ZipArchiveWriter();
    // The browser cancelling the download destroys the output; Git must stop with it instead of finishing a bundle
    // nobody will read, and the scratch directory is removed only once Git has actually stopped.
    const stopGit = new AbortController();
    writer.readable.once('close', () => stopGit.abort(new Error('The download was cancelled.')));
    const scratch = join(deps.scratchDir, 'export-' + newId());
    const progress = deps.progress;
    const progressId = query.progressId;
    let plannedTotal = 2 + (tasks.length > 0 ? 1 : 0) + (schedulesText === null ? 0 : 1) + (coordinationText === null ? 0 : 1) + revisionBoards.length;
    for (const item of planned) {
      plannedTotal += 1 + (categories.attachments ? (item.task.attachments?.length ?? 0) : 0) + item.sessions.length + (item.branch === null ? 0 : 1);
    }
    progress.begin(progressId, 'preparing', plannedTotal);

    const tick = (): void => {
      progress.advance(progressId, { phase: 'writing', done: writer.entryCount, total: Math.max(plannedTotal, writer.entryCount + 1) });
    };
    const json = async (name: string, text: string): Promise<void> => { await writer.addBuffer(name, text, { method: 'deflate' }); tick(); };

    /** Re-evaluate one task and compare it with what the manifest was built from. */
    const guard = async (item: PlannedTask): Promise<{ task: HubTask; notes: Note[] }> => {
      const changed = (why: string): KanbanError => new KanbanError('TRANSFER_TASK_CHANGED', 'Task "' + item.task.title + '" changed while it was being exported (' + why + '). The export was stopped and produced no archive; try again when nothing is running.', { taskId: item.task.id, title: item.task.title });
      const fresh = deps.hubs.requireHub(hubId);
      const current = fresh.tasks.find(task => task.id === item.task.id);
      if (current === undefined) throw changed('the task was deleted');
      const task = structuredClone(current);
      const notes = structuredClone(notesOfTask(fresh, task.id));
      const reasons = await taskActivityReasons(task, deps.sessions);
      if (reasons.length > 0) throw changed('it became active: ' + reasons.map(reason => REASON_LABEL[reason]).join(', '));
      const counts = await Promise.all(item.sessions.map(async session => (await deps.persistence.stat(session.sessionId))?.eventCount));
      if (fingerprint(task, notes, counts) !== item.baseline) throw changed('its record, notes, or conversations are different from when the export started');
      return { task, notes };
    };

    const exportTask = async (item: PlannedTask): Promise<void> => {
      const taskId = item.task.id;
      const before = await guard(item);
      let exported: ExportedBranch | null = null;
      let bundleFile: string | null = null;
      try {
        if (item.branch !== null) {
          const runner = await deps.git.runnerFor(item.project.id);
          if (runner === undefined) throw new KanbanError('TRANSFER_FAILED', 'The repository of task "' + item.task.title + '" is no longer available.', { taskId });
          await mkdir(scratch, { recursive: true, mode: 0o700 });
          bundleFile = join(scratch, taskId + '.bundle');
          exported = await exportBranch({ run: runner, branch: item.branch, defaultBranch: await deps.git.defaultBranch(item.project.id), file: bundleFile, signal: stopGit.signal });
        }
        const payload: ArchivedTaskPayload = {
          task: before.task, notes: before.notes,
          sessions: item.sessions.map(session => ({ sessionId: session.sessionId, parentSessionId: session.parentSessionId })),
          branch: exported === null ? null : { name: exported.name, tip: exported.tip, base: exported.base, bundled: exported.bundled },
        };
        await json(taskEntry(taskId), JSON.stringify(payload));

        if (categories.attachments) {
          for (const attachment of before.task.attachments ?? []) {
            const source = await deps.attachments.openRead(taskId, attachment);
            await writer.addStream(taskAttachmentEntry(taskId, attachment.id), drain(source), { method: 'store' });
            tick();
          }
        }
        for (const session of item.sessions) {
          await writer.addStream(taskSessionEntry(taskId, session.sessionId), sessionLines(deps.persistence, session.sessionId, async () => { await guard(item); }, deps.timer), { method: 'deflate' });
          tick();
          const files = await deps.questions.listAnswerFiles(session.sessionId);
          const state: ArchivedQuestionState = {
            projection: (await deps.questions.projections.load(session.sessionId)) ?? null,
            drafts: (await deps.questions.drafts.load(session.sessionId)) ?? null,
            revisions: (await deps.questions.revisions.load(session.sessionId)) ?? null,
            answerFiles: files.map(file => ({ id: file.id, name: file.name, bytes: file.bytes })),
          };
          if (state.projection === null && state.drafts === null && state.revisions === null && files.length === 0) continue;
          await json(taskQuestionsEntry(taskId, session.sessionId), JSON.stringify(state));
          for (const file of files) {
            const source = await deps.questions.openAnswerFile(session.sessionId, file.id);
            await writer.addStream(taskAnswerFileEntry(taskId, session.sessionId, file.id), drain(source), { method: 'store' });
            tick();
          }
        }
        if (exported !== null && exported.bundled && bundleFile !== null) {
          await writer.addStream(taskBundleEntry(taskId), drain(createReadStream(bundleFile)), { method: 'store' });
          tick();
        }
        await guard(item);
      } finally {
        if (bundleFile !== null) await rm(bundleFile, { force: true }).catch(() => undefined);
      }
    };

    const pipeline = async (): Promise<void> => {
      try {
        await writer.addBuffer(MANIFEST_ENTRY, manifestText, { method: 'deflate' });
        progress.advance(progressId, { phase: 'writing', done: writer.entryCount, total: plannedTotal });
        if (tasks.length > 0) await json(PROJECTS_ENTRY, projectsText);
        if (schedulesText !== null) await json(SCHEDULES_ENTRY, schedulesText);
        if (coordinationText !== null) await json(COORDINATION_ENTRY, coordinationText);
        for (const boardId of revisionBoards) {
          const log = await deps.revisions.load(boardId);
          if (log !== undefined) await json(boardRevisionsEntry(boardId), JSON.stringify({ log: encodeRevisionLog(log) } satisfies ArchivedRevisionLog));
        }
        for (const item of planned) await exportTask(item);
        const trailer: ArchiveTrailer = { entryCount: writer.entryCount, complete: true };
        await json(TRAILER_ENTRY, JSON.stringify(trailer));
        await writer.finalize();
        progress.finish(progressId, writer.entryCount);
      } catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error));
        // Destroying the output is what keeps a complete-looking archive from existing.
        writer.abort(failure);
        progress.fail(progressId, failure.message);
      } finally {
        await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
      }
    };
    void pipeline();
    return { fileName: suggestedFileName(hub.name, now()), stream: writer.readable };
  }

  return { prepare, openExport };
}

/** Yield a readable's chunks and destroy it afterwards, so a failed entry never leaks a descriptor. */
async function* drain(source: Readable): AsyncGenerator<Uint8Array> {
  try { for await (const chunk of source) yield typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Uint8Array); }
  finally { source.destroy(); }
}
