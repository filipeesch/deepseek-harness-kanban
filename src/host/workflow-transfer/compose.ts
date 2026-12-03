import path from 'node:path';
import type { Readable } from 'node:stream';
import { KanbanError } from '../../shared/errors.js';
import type { CommandResult, GitExecutor } from '../../shared/ports.js';
import type { GitProject, HubState, Project, ProjectInput, Task, TaskAttachment } from '../../shared/types.js';
import { isGitProject } from '../../shared/project.js';
import type { BoardAdministration } from '../board-administration.js';
import type { HubRepository } from '../hub-repository.js';
import type { QuestionDraftStore, QuestionRevisionStore, QuestionStore } from '../question-storage.js';
import type { RevisionStore } from '../revision-storage.js';
import type { TaskAttachmentStore } from '../task-attachments/store.js';
import { createTransferExporter, type ExportQuestionPorts } from './export-service.js';
import type { GitRunner } from './git-bundles.js';
import { createTransferImporter, type TransferFileStore } from './import-service.js';
import { TransferProgressRegistry } from './progress.js';
import type { TransferService } from './service.js';
import type { SessionCopyPersistence } from './sessions.js';
import { TransferUploads } from './uploads.js';

/**
 * Compose the transfer service from the host pieces that exist at runtime.
 *
 * Every dependency that touches the DSH host (session persistence, the confined Git
 * executor, the worktree coordinator, project registration) arrives through a narrow
 * port, so this module is the one place that knows how the pieces fit and tests can
 * replace any of them.
 */

export interface TransferCompositionDeps {
  readonly hubs: HubRepository;
  readonly boards: BoardAdministration;
  /** The conversation persistence, adapted to the copy interface. */
  readonly persistence: SessionCopyPersistence;
  /** The conversations a set of roots owns, subagents included, as the native topology reports them. */
  readonly lineageOf: (sessionIds: readonly string[]) => Promise<ReadonlyArray<{ readonly sessionId: string; readonly parentSessionId: string | null }>>;
  readonly sessions: { isIdle(sessionId: string): Promise<boolean>; idleReport?: (sessionId: string) => Promise<import('../../shared/conversation-idle.js').ConversationIdleReport> };
  readonly executor: GitExecutor;
  readonly taskAttachments: TaskAttachmentStore;
  readonly answerAttachments: TaskAttachmentStore;
  readonly questions: { storage: QuestionStore; drafts: QuestionDraftStore; revisions: QuestionRevisionStore };
  readonly revisionStore: Pick<RevisionStore, 'load' | 'save'>;
  /** Register a project from a folder the person chose. */
  readonly registerProject: (hubId: string, input: ProjectInput) => Promise<Project>;
  /** Bind the native workspace of an adopted project. */
  readonly ensureProjectWorkspace?: (hubId: string, projectId: string) => Promise<void>;
  /** Create a task's worktree on an existing branch through the worktree coordinator. */
  readonly createWorktree: (taskId: string, input: { branch: string; path?: string }) => Promise<{ path: string }>;
  /** Point a task's conversations at a directory. */
  readonly setDirectory: (sessionId: string, directory: string) => Promise<void>;
  /** Add restored conversations to a native workspace so the drawer and the session list show them. */
  readonly attachSessions: (workspaceId: string, sessionIds: readonly string[]) => Promise<void>;
  /** Whether a checkout has uncommitted changes. */
  readonly isDirty: (project: GitProject, path: string, sessionIds: string[]) => Promise<boolean>;
  /** Records the duration of each synchronous slice of a session log, as the host work metrics keep them. */
  readonly timer?: import('./sessions.js').SliceTimer;
  /** The plugin's private directory for uploads and scratch files. */
  readonly privateDirectory: string;
  readonly report?: (error: unknown) => void;
}

/** The Git subcommands that change the repository or write a file; every other call only reads. */
export function gitCommandWrites(args: readonly string[]): boolean {
  const [command, subcommand] = args;
  if (command === 'fetch' || command === 'branch' || command === 'worktree' || command === 'update-ref') return true;
  return command === 'bundle' && subcommand === 'create';
}

/**
 * A command runner that goes through the host's confined Git executor, so every Git call
 * keeps its policy. Reads run as reads: only a call that writes asks for write access, and
 * the executor alone decides whether the sandbox allows it.
 */
export function projectGitRunner(executor: GitExecutor, project: GitProject, sessionIds: string[]): GitRunner {
  return async (args: string[], options?: { signal?: AbortSignal }): Promise<CommandResult> => {
    const writes = gitCommandWrites(args);
    return executor.run(project, [...args], sessionIds, options?.signal, writes ? 'write' : 'read', writes ? 'tree' : 'read');
  };
}

function lookupTask(hub: HubState, taskId: string): Task | undefined { return hub.tasks.find(task => task.id === taskId); }

/** Build the live transfer service. */
export function createTransferService(deps: TransferCompositionDeps): TransferService {
  const progress = new TransferProgressRegistry();
  const uploads = new TransferUploads(path.join(deps.privateDirectory, 'transfer-uploads'));
  const scratchDir = path.join(deps.privateDirectory, 'transfer-scratch');
  void uploads.sweep().catch(error => deps.report?.(error));

  const projectOf = (hubId: string, projectId: string): Project | undefined => deps.hubs.requireHub(hubId).projects.find(project => project.id === projectId);
  // Read-only lookups use the stored views, which are never copied and are never mutated here.
  const hubOfTask = (taskId: string): HubState | undefined => deps.hubs.hubViews().find(hub => lookupTask(hub, taskId) !== undefined);
  const gitFor = (projectId: string, hubIdHint?: string): { project: GitProject; sessionIds: string[] } | undefined => {
    const hub = hubIdHint === undefined ? deps.hubs.hubViews().find(candidate => candidate.projects.some(project => project.id === projectId)) : deps.hubs.requireHub(hubIdHint);
    const project = hub === undefined ? undefined : projectOf(hub.id, projectId);
    return project !== undefined && isGitProject(project) ? { project, sessionIds: [] } : undefined;
  };
  const runnerFor = async (projectId: string): Promise<GitRunner | undefined> => {
    const found = gitFor(projectId);
    return found === undefined ? undefined : projectGitRunner(deps.executor, found.project, found.sessionIds);
  };

  /**
   * The draft answer files of one conversation, named by its stored drafts.
   *
   * A draft records each file it holds (identity, name, length) under a question page or
   * the round, so the drafts are the authority on which files belong to the conversation;
   * a file in the directory that no draft names is unreachable and is not exported.
   */
  const answerFilesOf = (sessionId: string): Array<{ id: string; name: string; bytes: number }> => {
    const record = deps.questions.drafts.load(sessionId);
    if (record === undefined) return [];
    const found = new Map<string, { id: string; name: string; bytes: number }>();
    for (const draft of Object.values(record.drafts)) {
      for (const files of Object.values(draft.pageAttachments ?? {})) for (const file of files) found.set(file.id, { id: file.id, name: file.name, bytes: file.bytes });
      for (const file of draft.roundAttachments ?? []) found.set(file.id, { id: file.id, name: file.name, bytes: file.bytes });
    }
    return [...found.values()];
  };
  const questionPorts: ExportQuestionPorts = {
    projections: { load: id => deps.questions.storage.load(id) },
    drafts: { load: id => deps.questions.drafts.load(id) },
    revisions: { load: id => deps.questions.revisions.load(id) },
    listAnswerFiles: async sessionId => answerFilesOf(sessionId),
    openAnswerFile: async (sessionId, fileId) => {
      const file = answerFilesOf(sessionId).find(candidate => candidate.id === fileId);
      if (file === undefined) throw new KanbanError('ATTACHMENT_MISSING', 'That file is no longer stored for this conversation.', { attachmentId: fileId });
      return deps.answerAttachments.openRead(sessionId, file);
    },
  };

  const exporter = createTransferExporter({
    hubs: deps.hubs,
    sessions: deps.sessions,
    persistence: deps.persistence,
    lineageOf: deps.lineageOf,
    git: {
      runnerFor,
      isDirty: async taskId => {
        const hub = hubOfTask(taskId);
        const task = hub === undefined ? undefined : lookupTask(hub, taskId);
        const project = hub === undefined || task === undefined ? undefined : projectOf(hub.id, task.projectId);
        if (task?.worktree === null || task === undefined || project === undefined || !isGitProject(project)) return false;
        return deps.isDirty(project, task.worktree.path, [...task.sessionIds]);
      },
      defaultBranch: projectId => { const found = gitFor(projectId); return found?.project.defaultBranch ?? null; },
    },
    attachments: { openRead: (taskId: string, attachment: TaskAttachment): Promise<Readable> => deps.taskAttachments.openRead(taskId, attachment) },
    questions: questionPorts,
    revisions: { load: boardId => deps.revisionStore.load(boardId) },
    scratchDir,
    progress,
    ...(deps.timer === undefined ? {} : { timer: deps.timer }),
  });

  const fileStore = (store: TaskAttachmentStore): TransferFileStore => ({
    storeStream: (owner, attachment, source) => store.storeStream(owner, attachment, source),
    remove: (owner, attachment) => store.remove(owner, attachment),
  });

  const importer = createTransferImporter({
    hubs: {
      requireHub: id => deps.hubs.requireHub(id),
      hub: id => deps.hubs.hub(id),
      // A task identifier is unique across Hubs, so a task another Hub holds is a collision too.
      allTaskIds: () => new Set(deps.hubs.hubViews().flatMap(hub => hub.tasks.map(task => task.id))),
    },
    uploads: { require: id => uploads.require(id), discard: id => uploads.discard(id), freeBytes: () => uploads.freeBytes() },
    boards: deps.boards,
    projects: { register: (hubId, input) => deps.registerProject(hubId, input) },
    ...(deps.ensureProjectWorkspace === undefined ? {} : { workspaces: { ensureProject: deps.ensureProjectWorkspace } }),
    sessions: deps.persistence,
    attachments: fileStore(deps.taskAttachments),
    questions: {
      projections: deps.questions.storage,
      drafts: deps.questions.drafts,
      revisions: deps.questions.revisions,
      answerFiles: fileStore(deps.answerAttachments),
    },
    revisionsStore: deps.revisionStore,
    git: { runnerFor, createWorktree: deps.createWorktree },
    onWorktreeReady: async (_taskId, worktreePath, sessionIds) => {
      for (const sessionId of sessionIds) {
        try { await deps.setDirectory(sessionId, worktreePath); } catch (error) { deps.report?.(error); }
      }
    },
    scratchDir,
    progress,
    ...(deps.timer === undefined ? {} : { timer: deps.timer }),
    report: deps.report,
  });

  return {
    prepare: request => exporter.prepare(request),
    async openExport(query) {
      progress.begin(query.progressId, 'preparing', 0);
      return exporter.openExport(query);
    },
    storeUpload: (body, declaredBytes) => uploads.store(body, declaredBytes),
    read: request => importer.read(request),
    async apply(request) {
      const result = await importer.apply(request);
      // Restored conversations join their project's workspace only after the whole apply, so a
      // failure here never changes what the import reports as landed.
      for (const outcome of result.tasks) {
        if (outcome.status !== 'imported') continue;
        try {
          const hub = deps.hubs.requireHub(request.hubId);
          const task = lookupTask(hub, outcome.taskId);
          const project = task === undefined ? undefined : projectOf(hub.id, task.projectId);
          if (task === undefined || project === undefined || task.sessionIds.length === 0) continue;
          await deps.ensureProjectWorkspace?.(hub.id, project.id);
          const workspaceId = projectOf(hub.id, project.id)?.workspaceId;
          if (workspaceId !== undefined) await deps.attachSessions(workspaceId, task.sessionIds);
        } catch (error) { deps.report?.(error); }
      }
      return result;
    },
    discard: uploadId => uploads.discard(uploadId),
    progress: id => progress.read(id),
  };
}
