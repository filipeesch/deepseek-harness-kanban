import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { KanbanError, invariant } from '../shared/errors.js';
import type { AgentModelFallback, AutoModePause, Board, BoardSettings, ContextOperation, HubSchedule, HubState, HubTask, KanbanMeta, KanbanSettings, KanbanState, NewTask, Note, OperationRequest, Project, ProjectInput, TaskAttachment, Workflow } from '../shared/types.js';
import { repositoryLane } from './repository-lane.js';
import type { HubStorage } from '../shared/ports.js';
import { HubStateSchema, initialHubState, defaultHubState } from '../domain/hub-schema.js';
import { createCoordinationPlan, finishCoordinationWork, patchCoordinationPlan, recordCoordinationEntry, seedCoordinationEntries, settleCoordinationHalt, settleCoordinationRelease, settleCoordinationWake, startCoordinationPlan, stopCoordinationPlan, type CoordinationFinishResult, type CoordinationPatchResult, type CoordinationPlanInput, type CoordinationPlanPatch, type CoordinationStartInput, type CoordinationStopInput, type CoordinationStopResult } from '../domain/coordination-plan.js';
import type { CoordinationPlan, CoordinationRelease } from '../shared/coordination.js';
import type { NoteInput, OperationDeps, TaskTextPatch } from '../domain/hub-operations.js';
import * as operations from '../domain/hub-operations.js';
import type { WorkflowTextEdit } from '../domain/workflow-edit.js';
import { assertRevision, isDomainId } from '../domain/validation.js';
import { withProjectKeys } from '../domain/project-key.js';

export interface HubRepositoryOptions { id?: () => string; now?: () => string }
export interface LocatedTask { hubId: string; hub: HubState; board: Board; project: Project; task: HubTask }
/**
 * One task resolved to its Hub, board, and project without cloning them. Every
 * stored reference belongs to the current snapshot and MUST be treated as read-only.
 */
export interface LocatedTaskView { readonly hubId: string; readonly hub: Readonly<HubState>; readonly board: Readonly<Board>; readonly project: Readonly<Project>; readonly task: Readonly<HubTask> }
/**
 * One task resolved to its Hub without cloning it. The references belong to the
 * stored snapshot, so a caller MUST treat them as read-only.
 */
export interface LocatedTaskRef { readonly hubId: string; readonly hub: HubState; readonly task: HubTask }
/** One project's identity and whether it holds a relocation journal. */
export interface ProjectSummary { readonly hubId: string; readonly projectId: string; readonly hasOperation: boolean }
/**
 * One task's identity and conversation ids without cloning the Hub that owns it. The
 * arrays belong to the stored snapshot and MUST be treated as read-only.
 */
export interface TaskSummary {
  readonly hubId: string;
  readonly boardId: string;
  readonly projectId: string;
  readonly taskId: string;
  readonly sessionIds: readonly string[];
  readonly closedSessionIds: readonly string[];
  readonly autoModeEnabled: boolean;
  readonly instructionPending: { readonly columnId: string; readonly enteredAt: number } | null;
  /** A tool-created card still has a queued first start that did not settle before restart. */
  readonly firstStartPending: boolean;
  readonly hasOperation: boolean;
  readonly hasPendingTransition: boolean;
  readonly worktreePath: string | null;
  readonly unclaimedWorktreePaths: readonly string[];
  readonly operationAttemptPath: string | null;
  readonly pendingWorktreePath: string | null;
}

/** The recorded context operation as binding decisions need it, without the journal payload. */
export interface WorktreeOperationRecord {
  readonly id: string;
  readonly kind: OperationRequest['kind'];
  readonly phase: ContextOperation['phase'];
  readonly targetPath: string | null;
  readonly requestPath: string | null;
  readonly createdAt: string;
}
/**
 * One task's checkout binding, without cloning the Hub that owns it. Destructive
 * decisions, name occupancy, and resume all read this projection. The arrays
 * belong to the stored snapshot and MUST be treated as read-only.
 */
export interface WorktreeBinding {
  readonly hubId: string;
  readonly taskId: string;
  readonly title: string;
  readonly projectId: string;
  /** The repository lane this task's project serializes on. */
  readonly lane: string;
  readonly sessionIds: readonly string[];
  readonly worktreePath: string | null;
  readonly worktreeBranch: string | null;
  readonly unclaimedWorktreePaths: readonly string[];
  readonly operationAttemptPath: string | null;
  readonly pendingWorktreePath: string | null;
  readonly operation: WorktreeOperationRecord | null;
}

function storageFailure(operation: 'load' | 'save' | 'delete', error: unknown): KanbanError {
  const detail = error instanceof Error ? error.message : String(error);
  const code = operation === 'load' ? 'STORAGE_LOAD_FAILED' : operation === 'delete' ? 'STORAGE_DELETE_FAILED' : 'STORAGE_SAVE_FAILED';
  return new KanbanError(code, 'Could not durably ' + operation + ' Kanban state: ' + detail);
}

function nameKey(value: string): string { return value.trim().toLocaleLowerCase(); }
/**
 * Fill in the key a stored project record predates, before the Hub schema reads it.
 * The backfill is scripted and runs once: a record whose projects already carry
 * keys is returned untouched, so the second open writes nothing.
 */
function withHubProjectKeys(raw: unknown): unknown {
  if (raw === null || typeof raw !== 'object' || !('projects' in raw)) return raw;
  const projects = (raw as { projects?: unknown }).projects;
  if (!Array.isArray(projects)) return raw;
  const keyed = withProjectKeys(projects as Array<{ name: string; projectKey?: string }>);
  return keyed.every((project, index) => project === projects[index]) ? raw : { ...raw, projects: keyed };
}
/**
 * Move the retired card links into the inert local copy before the aggregate is
 * parsed. The copy keeps the exact identifiers, types, and endpoints, and the
 * second open finds nothing left to copy.
 */
function withInertLegacyLinks(raw: unknown): unknown {
  if (raw === null || typeof raw !== 'object' || !('relations' in raw)) return raw;
  const relations = (raw as { relations?: unknown }).relations;
  if (!Array.isArray(relations) || relations.length === 0) return raw;
  const coordination = (raw as { coordination?: unknown }).coordination;
  const base = typeof coordination === 'object' && coordination !== null ? coordination as Record<string, unknown> : {};
  const planned = Array.isArray(base.plans) ? base.plans : [];
  const entries = Array.isArray(base.entries) ? base.entries : [];
  const releases = Array.isArray(base.releases) ? base.releases : [];
  const existing = Array.isArray(base.legacyLinks) ? base.legacyLinks as Array<{ id?: unknown }> : [];
  const known = new Set(existing.map(value => value?.id));
  const copied = relations.flatMap(value => {
    if (value === null || typeof value !== 'object') return [];
    const relation = value as { id?: unknown; type?: unknown; from?: unknown; to?: unknown };
    if (typeof relation.id !== 'string' || known.has(relation.id)) return [];
    known.add(relation.id);
    return [{ id: relation.id, type: typeof relation.type === 'string' ? relation.type : 'related', from: String(relation.from), to: String(relation.to) }];
  });
  const next: Record<string, unknown> = { ...(raw as Record<string, unknown>), coordination: { plans: planned, entries, releases, ...(existing.length === 0 ? {} : { legacyLinks: existing }), legacyLinks: [...existing, ...copied] } };
  delete next.relations;
  return next;
}

function parseHub(value: unknown, message: string): HubState {
  try { return HubStateSchema.parse(value); }
  catch (error) { throw new KanbanError('INVALID_STATE', message, { cause: error instanceof Error ? error.message : String(error) }); }
}

/**
 * One authoritative Hub-record writer. Writes are serialized through a single
 * tail so names, the last-Hub invariant, settings, and cross-Hub ownership have
 * one ordering. The storage adapter still persists one Hub record per write.
 */
export class HubRepository {
  private readonly hubs = new Map<string, HubState>();
  /** A failed uncertain reconciliation blocks writes until the repository is reopened. */
  private readonly uncertainHubs = new Set<string>();
  private summaries: readonly TaskSummary[] | undefined;
  private bindings: readonly WorktreeBinding[] | undefined;
  private projectSummaryCache: readonly ProjectSummary[] | undefined;
  private hubViewCache: readonly Readonly<HubState>[] | undefined;
  /** Monotonic token identifying the committed state; bumped by every change. */
  private revisionToken = 0;
  private meta: KanbanMeta;
  private readonly listeners = new Set<() => void>();
  private readonly mutationContext = new AsyncLocalStorage<{ active: boolean }>();
  private tail: Promise<void> = Promise.resolve();
  private readonly id: () => string;
  private readonly now: () => string;
  private disposed = false;

  private constructor(private readonly storage: HubStorage, hubs: HubState[], meta: KanbanMeta, options: HubRepositoryOptions = {}) {
    this.hubs = new Map(hubs.map(hub => [hub.id, hub]));
    this.meta = meta;
    this.id = options.id ?? randomUUID;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  static async open(storage: HubStorage, options: HubRepositoryOptions = {}): Promise<HubRepository> {
    invariant(storage && typeof storage.loadAll === 'function', 'INVALID_STORAGE', 'HubStorage must provide loadAll.');
    let loaded: Awaited<ReturnType<HubStorage['loadAll']>>;
    try { loaded = await storage.loadAll(); }
    catch (error) { throw storageFailure('load', error); }
    const hubIds = new Set<string>();
    for (const hub of loaded.hubs) { invariant(!hubIds.has(hub.id), 'INVALID_STATE', 'A Hub identifier is duplicated in storage.'); hubIds.add(hub.id); }
    const hubs: HubState[] = [];
    for (const raw of loaded.hubs) {
      const normalized = withInertLegacyLinks(withHubProjectKeys(raw));
      const hub = parseHub(normalized, 'Stored Hub data is invalid.');
      const before = hub.coordination?.entries.length ?? 0;
      seedCoordinationEntries(hub);
      const seeded = (hub.coordination?.entries.length ?? 0) !== before;
      // One write repairs a stored record: the retired links become the inert copy,
      // and a task's provable current placement becomes an entry fact.
      if (normalized !== raw || seeded) {
        try { await storage.saveHub(structuredClone(hub)); }
        catch (error) { throw storageFailure('save', error); }
      }
      hubs.push(hub);
    }
    const repository = new HubRepository(storage, hubs, loaded.meta, options);
    if (repository.hubs.size === 0) {
      const at = repository.now();
      const hub = parseHub(defaultHubState(repository.allocateId('default', new Set()), 'My Hub', repository.allocateId('board', new Set()), 'Kanban', at), 'Could not create the default Hub.');
      await repository.persistHub(hub);
      repository.hubs.set(hub.id, hub);
      await repository.persistMeta({ ...repository.meta, initializedAt: at });
      repository.meta = { ...repository.meta, initializedAt: at };
    }
    repository.assertLoadedOwnership();
    // Loading establishes the initial committed state as a new revision.
    repository.changed();
    return repository;
  }

  private allocateId(prefix: string, existing: Set<string>): string {
    if (isDomainId(prefix) && !existing.has(prefix)) return prefix;
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidate = this.id();
      if (isDomainId(candidate) && !existing.has(candidate)) return candidate;
    }
    throw new KanbanError('ID_COLLISION', 'Could not allocate a unique identifier.');
  }

  private hubId(name: string): string {
    const slug = name.trim().toLocaleLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
    return this.allocateId(slug || 'hub', new Set(this.hubs.keys()));
  }

  private assertLoadedOwnership(): void {
    const taskIds = new Set<string>();
    const sessionIds = new Set<string>();
    const projectIds = new Set<string>();
    const boardIds = new Set<string>();
    const scheduleIds = new Set<string>();
    const names = new Set<string>();
    for (const hub of this.hubs.values()) {
      invariant(!names.has(nameKey(hub.name)), 'INVALID_STATE', 'A Hub name is owned by more than one Hub.');
      names.add(nameKey(hub.name));
      for (const board of hub.boards) {
        invariant(!boardIds.has(board.id), 'INVALID_STATE', 'A board identifier is owned by more than one Hub.');
        boardIds.add(board.id);
      }
      for (const project of hub.projects) {
        invariant(!projectIds.has(project.id), 'INVALID_STATE', 'A project identifier is owned by more than one Hub.');
        projectIds.add(project.id);
      }
      for (const schedule of hub.schedules ?? []) {
        invariant(!scheduleIds.has(schedule.id), 'INVALID_STATE', 'A schedule identifier is owned by more than one Hub.');
        scheduleIds.add(schedule.id);
      }
      for (const task of hub.tasks) {
        invariant(!taskIds.has(task.id), 'INVALID_STATE', 'A task identifier is owned by more than one Hub.');
        taskIds.add(task.id);
        for (const sessionId of task.sessionIds) {
          invariant(!sessionIds.has(sessionId), 'INVALID_STATE', 'A native session is owned by more than one Hub.');
          sessionIds.add(sessionId);
        }
      }
    }
  }

  private assertCrossHubOwnership(next: HubState): void {
    const taskIds = new Set<string>();
    const sessionIds = new Set<string>();
    const projectIds = new Set<string>();
    const boardIds = new Set<string>();
    const scheduleIds = new Set<string>();
    for (const hub of this.hubs.values()) {
      if (hub.id === next.id) continue;
      for (const project of hub.projects) projectIds.add(project.id);
      for (const board of hub.boards) boardIds.add(board.id);
      for (const schedule of hub.schedules ?? []) scheduleIds.add(schedule.id);
      for (const task of hub.tasks) {
        taskIds.add(task.id);
        for (const sessionId of task.sessionIds) sessionIds.add(sessionId);
      }
    }
    for (const project of next.projects) invariant(!projectIds.has(project.id), 'PROJECT_ID_CONFLICT', 'A project identifier is already owned by another Hub.');
    for (const board of next.boards) invariant(!boardIds.has(board.id), 'BOARD_ID_CONFLICT', 'A board identifier is already owned by another Hub.');
    for (const schedule of next.schedules ?? []) invariant(!scheduleIds.has(schedule.id), 'SCHEDULE_ID_CONFLICT', 'A schedule identifier is already owned by another Hub.');
    for (const task of next.tasks) {
      invariant(!taskIds.has(task.id), 'TASK_ID_CONFLICT', 'A task identifier is already owned by another Hub.');
      for (const sessionId of task.sessionIds) invariant(!sessionIds.has(sessionId), 'SESSION_IN_USE', 'A native session is already owned by another Hub.');
    }
  }

  private async persistHub(hub: HubState): Promise<void> {
    invariant(!this.uncertainHubs.has(hub.id), 'EXCEPTION_COMMIT_UNCERTAIN', 'Reopen the repository before writing this Hub; an exceptional finalization remains unverified.');
    try { await this.storage.saveHub(structuredClone(hub)); }
    catch (error) { throw storageFailure('save', error); }
  }

  private async persistMeta(meta: KanbanMeta): Promise<void> {
    try { await this.storage.saveMeta(structuredClone(meta)); }
    catch (error) { throw storageFailure('save', error); }
  }

  /** The current state token. It changes exactly when committed state changes. */
  revision(): number { return this.revisionToken; }

  private changed(): void {
    this.revisionToken += 1;
    this.summaries = undefined;
    this.bindings = undefined;
    this.projectSummaryCache = undefined;
    this.hubViewCache = undefined;
    for (const listener of [...this.listeners]) {
      try { listener(); } catch { /* An observer cannot roll back or poison a durable commit. */ }
    }
  }

  subscribe(listener: () => void): () => void {
    invariant(typeof listener === 'function', 'INVALID_INPUT', 'A subscription requires a listener.');
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /**
   * Every Hub as detached copies, for callers that retain or mutate the value.
   * Read-only callers use hubViews() instead.
   */
  list(): HubState[] {
    return this.sortedHubs().map(hub => structuredClone(hub) as HubState);
  }

  /** One stored Hub without cloning it. Treat the result as read-only. */
  viewHub(hubId: string): Readonly<HubState> | undefined {
    return this.hubs.get(hubId);
  }

  /** Every stored Hub in list() order, without cloning. Treat the results as read-only. */
  hubViews(): readonly Readonly<HubState>[] {
    if (this.hubViewCache !== undefined) return this.hubViewCache;
    this.hubViewCache = this.sortedHubs();
    return this.hubViewCache;
  }

  private sortedHubs(): Readonly<HubState>[] {
    return [...this.hubs.values()]
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
  }

  /** The public settings record the snapshot carries, without a Hub copy. */
  settingsRevisionView(): KanbanSettings {
    return { revision: this.meta.settingsRevision, ...(this.meta.worktreeBasePath ? { worktreeBasePath: this.meta.worktreeBasePath } : {}) };
  }

  snapshot(): KanbanState {
    return {
      hubs: this.list(),
      settings: this.settingsRevisionView(),
    };
  }

  settingsView(): BoardSettings {
    return this.meta.worktreeBasePath ? { worktreeBasePath: this.meta.worktreeBasePath } : {};
  }

  /** One Hub as a detached copy, for callers that retain or mutate it; read-only callers use viewHub(). */
  get(hubId: string): HubState | undefined {
    const hub = this.hubs.get(hubId);
    return hub ? structuredClone(hub) : undefined;
  }

  requireHub(hubId: string): HubState {
    const hub = this.hubs.get(hubId);
    invariant(hub, 'HUB_NOT_FOUND', 'Hub does not exist.');
    return hub;
  }

  defaultHubId(): string {
    const first = this.list()[0];
    invariant(first, 'HUB_NOT_FOUND', 'No Hub exists.');
    return first.id;
  }

  resolveHubId(hubId?: string): string {
    if (hubId !== undefined) { this.requireHub(hubId); return hubId; }
    const hubs = this.list();
    invariant(hubs.length === 1, 'HUB_CONTEXT_REQUIRED', 'Choose a Hub explicitly when more than one exists.');
    return hubs[0]!.id;
  }

  hub(hubId: string): HubStore { return new HubStore(this, hubId); }

  defaultHub(): HubStore { return this.hub(this.defaultHubId()); }

  requireTask(taskId: string): LocatedTask {
    const found = this.findTask(taskId);
    invariant(found, 'TASK_NOT_FOUND', 'Task does not exist.');
    return found;
  }

  /** One task's stored references, or a refusal when it does not exist. Treat the result as read-only. */
  requireTaskView(taskId: string): LocatedTaskView {
    const found = this.findTaskView(taskId);
    invariant(found, 'TASK_NOT_FOUND', 'Task does not exist.');
    return found;
  }

  /** One task as detached copies, for callers that retain or mutate it; read-only callers use findTaskView(). */
  findTask(taskId: string): LocatedTask | undefined {
    for (const hub of this.hubs.values()) {
      const task = hub.tasks.find(value => value.id === taskId);
      if (!task) continue;
      const board = hub.boards.find(value => value.id === task.boardId);
      const project = hub.projects.find(value => value.id === task.projectId);
      if (!board || !project) return undefined;
      return { hubId: hub.id, hub: structuredClone(hub), board: structuredClone(board), project: structuredClone(project), task: structuredClone(task) };
    }
    return undefined;
  }

  /** One task's stored references, without cloning its Hub. Treat the result as read-only. */
  findTaskView(taskId: string): LocatedTaskView | undefined {
    for (const hub of this.hubs.values()) {
      const task = hub.tasks.find(value => value.id === taskId);
      if (!task) continue;
      const board = hub.boards.find(value => value.id === task.boardId);
      const project = hub.projects.find(value => value.id === task.projectId);
      if (!board || !project) return undefined;
      return { hubId: hub.id, hub, board, project, task };
    }
    return undefined;
  }

  /** Resolve many tasks in one pass over the Hubs, for a batch read that must stay cheap. */
  locateMany(taskIds: readonly string[]): LocatedTaskRef[] {
    const wanted = new Set(taskIds);
    const found: LocatedTaskRef[] = [];
    for (const hub of this.hubs.values()) {
      for (const task of hub.tasks) {
        if (!wanted.has(task.id)) continue;
        if (!hub.boards.some(value => value.id === task.boardId) || !hub.projects.some(value => value.id === task.projectId)) continue;
        found.push({ hubId: hub.id, hub, task });
        wanted.delete(task.id);
      }
      if (wanted.size === 0) break;
    }
    return found;
  }

  /** The Hub that owns one coordination plan; undefined when no Hub carries it. */
  planOwnerHub(planId: string): string | undefined {
    for (const hub of this.hubs.values()) {
      if ((hub.coordination?.plans ?? []).some(plan => plan.id === planId)) return hub.id;
    }
    return undefined;
  }

  /** One coordination plan and its Hub, read-only. */
  planRecord(planId: string): { hubId: string; plan: CoordinationPlan } | undefined {
    const hubId = this.planOwnerHub(planId);
    if (hubId === undefined) return undefined;
    const plan = (this.hubs.get(hubId)?.coordination?.plans ?? []).find(value => value.id === planId);
    return plan === undefined ? undefined : { hubId, plan: structuredClone(plan) };
  }

  /** The Hub that owns one committed release; undefined when no Hub carries it. */
  releaseOwnerHub(releaseId: string): string | undefined {
    for (const hub of this.hubs.values()) {
      if ((hub.coordination?.releases ?? []).some(release => release.id === releaseId)) return hub.id;
    }
    return undefined;
  }

  /** Every task with a retained coordination hold, for the plan reconciliation pass. */
  coordinatedTaskIds(): readonly string[] {
    const ids: string[] = [];
    for (const hub of this.hubs.values()) {
      for (const task of hub.tasks) {
        if (task.pendingTransition?.coordination !== undefined || task.deferredFirstStart?.status === 'held') ids.push(task.id);
      }
    }
    return ids;
  }

  /** One project as detached copies, for callers that retain or mutate it. */
  findProject(projectId: string): { hubId: string; hub: HubState; project: Project } | undefined {
    for (const hub of this.hubs.values()) {
      const project = hub.projects.find(value => value.id === projectId);
      if (project) return { hubId: hub.id, hub: structuredClone(hub), project: structuredClone(project) };
    }
    return undefined;
  }

  /** The lightweight project read used by relocation resume, without cloning a Hub per project. */
  projectSummaries(): readonly ProjectSummary[] {
    if (this.projectSummaryCache !== undefined) return this.projectSummaryCache;
    const summaries: ProjectSummary[] = [];
    for (const hub of this.hubs.values()) {
      for (const project of hub.projects) summaries.push({ hubId: hub.id, projectId: project.id, hasOperation: project.operation !== undefined });
    }
    this.projectSummaryCache = summaries;
    return summaries;
  }

  /** One board as detached copies, for callers that retain or mutate it. */
  findBoard(boardId: string): { hubId: string; hub: HubState; board: Board } | undefined {
    for (const hub of this.hubs.values()) {
      const board = hub.boards.find(value => value.id === boardId);
      if (board) return { hubId: hub.id, hub: structuredClone(hub), board: structuredClone(board) };
    }
    return undefined;
  }

  /** Whether any task owns this Session, without cloning the Hub it belongs to. */
  hasTaskSession(sessionId: string): boolean {
    for (const hub of this.hubs.values()) {
      for (const task of hub.tasks) if (task.sessionIds.includes(sessionId)) return true;
    }
    return false;
  }

  /** One conversation's task as detached copies, for callers that retain or mutate it; read-only callers use findTaskViewBySession(). */
  findTaskBySession(sessionId: string): LocatedTask | undefined {
    for (const hub of this.hubs.values()) {
      const task = hub.tasks.find(value => value.sessionIds.includes(sessionId));
      if (!task) continue;
      const board = hub.boards.find(value => value.id === task.boardId);
      const project = hub.projects.find(value => value.id === task.projectId);
      if (!board || !project) return undefined;
      return { hubId: hub.id, hub: structuredClone(hub), board: structuredClone(board), project: structuredClone(project), task: structuredClone(task) };
    }
    return undefined;
  }

  /** One task's stored references for a conversation, without cloning its Hub. Treat the result as read-only. */
  findTaskViewBySession(sessionId: string): LocatedTaskView | undefined {
    for (const hub of this.hubs.values()) {
      const task = hub.tasks.find(value => value.sessionIds.includes(sessionId));
      if (!task) continue;
      const board = hub.boards.find(value => value.id === task.boardId);
      const project = hub.projects.find(value => value.id === task.projectId);
      if (!board || !project) return undefined;
      return { hubId: hub.id, hub, board, project, task };
    }
    return undefined;
  }

  /** Every task as detached copies, for callers that retain or mutate them; read-only callers use allTaskViews(). */
  allTasks(): LocatedTask[] {
    const result: LocatedTask[] = [];
    for (const hub of this.hubs.values()) {
      for (const task of hub.tasks) {
        const board = hub.boards.find(value => value.id === task.boardId);
        const project = hub.projects.find(value => value.id === task.projectId);
        if (board && project) result.push({ hubId: hub.id, hub: structuredClone(hub), board: structuredClone(board), project: structuredClone(project), task: structuredClone(task) });
      }
    }
    return result;
  }

  /** Every task's stored references, without cloning any Hub. Treat the result as read-only. */
  allTaskViews(): LocatedTaskView[] {
    const result: LocatedTaskView[] = [];
    for (const hub of this.hubs.values()) {
      for (const task of hub.tasks) {
        const board = hub.boards.find(value => value.id === task.boardId);
        const project = hub.projects.find(value => value.id === task.projectId);
        if (board && project) result.push({ hubId: hub.id, hub, board, project, task });
      }
    }
    return result;
  }

  /**
   * The lightweight board read: task identity, conversation ids, and the few task
   * fields hot paths need, rebuilt once per repository change instead of cloning the
   * owning Hub per task. Consumers MUST NOT mutate the returned values.
   */
  taskSummaries(): readonly TaskSummary[] {
    if (this.summaries !== undefined) return this.summaries;
    const summaries: TaskSummary[] = [];
    for (const hub of this.hubs.values()) {
      for (const task of hub.tasks) {
        summaries.push({
          hubId: hub.id,
          boardId: task.boardId,
          projectId: task.projectId,
          taskId: task.id,
          sessionIds: task.sessionIds,
          closedSessionIds: task.closedSessionIds,
          autoModeEnabled: task.autoMode?.enabled === true,
          instructionPending: task.instructionPending === undefined ? null : { columnId: task.instructionPending.columnId, enteredAt: task.instructionPending.enteredAt },
          firstStartPending: task.firstStart?.status === 'pending',
          hasOperation: task.operation !== null,
          hasPendingTransition: task.pendingTransition !== undefined,
          worktreePath: task.worktree?.path ?? null,
          unclaimedWorktreePaths: (task.unclaimedWorktrees ?? []).map(entry => entry.path),
          operationAttemptPath: task.operation?.createAttempt?.path ?? null,
          pendingWorktreePath: task.pendingTransition?.worktreeRequest?.path ?? null,
        });
      }
    }
    this.summaries = summaries;
    return summaries;
  }

  /**
   * The lightweight checkout-binding read: one record per task with its binding,
   * its reserved paths, and its recorded operation. Rebuilt once per repository
   * change instead of cloning the owning Hub per task. Consumers MUST NOT mutate
   * the returned values.
   */
  worktreeBindings(): readonly WorktreeBinding[] {
    if (this.bindings !== undefined) return this.bindings;
    const bindings: WorktreeBinding[] = [];
    for (const hub of this.hubs.values()) {
      for (const task of hub.tasks) {
        const project = hub.projects.find(value => value.id === task.projectId);
        if (!project) continue;
        const operation = task.operation;
        bindings.push({
          hubId: hub.id,
          taskId: task.id,
          title: task.title,
          projectId: task.projectId,
          lane: repositoryLane(project),
          sessionIds: task.sessionIds,
          worktreePath: task.worktree?.path ?? null,
          worktreeBranch: task.worktree?.branch ?? null,
          unclaimedWorktreePaths: (task.unclaimedWorktrees ?? []).map(entry => entry.path),
          operationAttemptPath: operation?.createAttempt?.path ?? null,
          pendingWorktreePath: task.pendingTransition?.worktreeRequest?.path ?? null,
          operation: operation === null
            ? null
            : {
              id: operation.id,
              kind: operation.request.kind,
              phase: operation.phase,
              targetPath: operation.targetPath ?? null,
              requestPath: operation.request.kind === 'create' || operation.request.kind === 'attach' ? operation.request.path : null,
              createdAt: operation.createdAt,
            },
        });
      }
    }
    this.bindings = bindings;
    return bindings;
  }

  async createHub(name: string): Promise<HubState> {
    return this.mutate(async () => {
      const value = name.trim();
      invariant(value.length > 0, 'INVALID_INPUT', 'Hub name must be nonempty text.');
      const key = nameKey(value);
      invariant(![...this.hubs.values()].some(hub => nameKey(hub.name) === key), 'HUB_NAME_CONFLICT', 'A Hub with this name already exists.');
      const at = this.now();
      const hub = parseHub(initialHubState(this.hubId(value), value, at), 'Could not create a valid Hub.');
      await this.persistHub(hub);
      this.hubs.set(hub.id, hub);
      this.changed();
      return structuredClone(hub);
    });
  }

  async renameHub(hubId: string, name: string, expectedRevision?: number): Promise<HubState> {
    return this.transact(hubId, draft => { operations.renameHub(draft, name, this.deps()); return draft; }, expectedRevision, draft => {
      const key = draft.name.trim().toLocaleLowerCase();
      invariant(![...this.hubs.values()].some(hub => hub.id !== draft.id && hub.name.trim().toLocaleLowerCase() === key), 'HUB_NAME_CONFLICT', 'A Hub with this name already exists.');
    });
  }

  async deleteHub(hubId: string): Promise<HubState> {
    return this.mutate(async () => {
      const hub = this.requireHub(hubId);
      invariant(!this.uncertainHubs.has(hubId), 'EXCEPTION_COMMIT_UNCERTAIN', 'Reopen the repository before deleting this Hub.');
      invariant(this.hubs.size > 1, 'LAST_HUB', 'At least one Hub must exist.');
      invariant(hub.tasks.length === 0, 'HUB_IN_USE', 'Delete the tasks in every board before deleting the Hub.');
      try { await this.storage.deleteHub(hubId); }
      catch (error) { throw storageFailure('delete', error); }
      this.hubs.delete(hubId);
      this.changed();
      return structuredClone(hub);
    });
  }

  async saveSettings(input: BoardSettings, expectedRevision?: number): Promise<BoardSettings> {
    return this.mutate(async () => {
      if (expectedRevision !== undefined) {
        assertRevision(expectedRevision);
        invariant(expectedRevision === this.meta.settingsRevision, 'REVISION_CONFLICT', 'Kanban settings have changed since this revision.');
      }
      invariant(this.meta.settingsRevision < Number.MAX_SAFE_INTEGER, 'REVISION_EXHAUSTED', 'Settings revision cannot be incremented safely.');
      const next = operations.normalizeSettings(input);
      const meta: KanbanMeta = { ...this.meta, settingsRevision: this.meta.settingsRevision + 1, ...(next.worktreeBasePath ? { worktreeBasePath: next.worktreeBasePath } : {}) };
      if (!next.worktreeBasePath) delete meta.worktreeBasePath;
      await this.persistMeta(meta);
      this.meta = meta;
      this.changed();
      return next;
    });
  }

  /**
   * One transaction. `beforeCommit` runs after every check and immediately before the
   * write is handed to storage, which is the last point a caller can still refuse it:
   * a storage write that has begun cannot be called back.
   */
  async transact<T>(hubId: string, change: (draft: HubState) => T | Promise<T>, expectedRevision?: number, validate?: (draft: HubState) => void, beforeCommit?: () => void): Promise<T> {
    return this.mutate(async () => {
      const current = this.requireHub(hubId);
      invariant(!this.uncertainHubs.has(hubId), 'EXCEPTION_COMMIT_UNCERTAIN', 'Reopen the repository before writing this Hub; an exceptional finalization remains unverified.');
      if (expectedRevision !== undefined) {
        assertRevision(expectedRevision);
        invariant(expectedRevision === current.revision, 'REVISION_CONFLICT', 'Hub state has changed since this revision.');
      }
      invariant(current.revision < Number.MAX_SAFE_INTEGER, 'REVISION_EXHAUSTED', 'Hub revision cannot be incremented safely.');
      const draft = structuredClone(current);
      const scope = { active: true };
      let result: T;
      try { result = await this.mutationContext.run(scope, () => change(draft)); }
      finally { scope.active = false; }
      validate?.(draft);
      invariant(draft.id === current.id && draft.createdAt === current.createdAt, 'INVALID_STATE', 'A transaction cannot change the Hub identity.');
      invariant(draft.revision === current.revision, 'INVALID_REVISION', 'Transactions cannot change their own revision.');
      draft.revision = current.revision + 1;
      draft.updatedAt = this.now();
      const next = parseHub(draft, 'Kanban state is invalid.');
      this.assertCrossHubOwnership(next);
      // The handoff to storage is the point of no return: once the write starts it
      // cannot be cancelled, so the caller refusal happens exactly here.
      beforeCommit?.();
      try { await this.persistHub(next); }
      catch (error) {
        if (current.tasks.some(task => task.pendingTransition?.exceptionUnfinalized !== undefined)
            || next.tasks.some(task => task.pendingTransition?.exceptionUnfinalized !== undefined)) this.uncertainHubs.add(hubId);
        throw error;
      }
      this.hubs.set(hubId, next);
      this.changed();
      return structuredClone(result);
    });
  }

  /**
   * Drop the placeholders no board of the Hub names.
   *
   * A cleanup runs after work that already committed, so it must be invisible when it has
   * nothing to drop: no write, no revision, no notification.
   */
  async pruneUncitedPlaceholders(hubId: string): Promise<string[]> {
    if (operations.uncitedPlaceholders(this.requireHub(hubId)).length === 0) return [];
    return this.transact(hubId, draft => operations.pruneUncitedPlaceholders(draft, this.deps()));
  }

  /** Resolve an uncertain exceptional finalization without guessing whether storage committed. */
  async reconcileExceptionalFinalization(hubId: string, taskId: string, pendingId: string, exceptionId: string): Promise<'prepared' | 'finalized'> {
    return this.mutate(async () => {
      try {
      const current = this.requireHub(hubId);
      invariant(this.storage.verifiedReadAfterFailedSave === true, 'EXCEPTION_COMMIT_UNCERTAIN', 'This storage cannot verify an uncertain save without reopening.');
      let raw: HubState | undefined;
      try { raw = (await this.storage.loadAll()).hubs.find(hub => hub.id === hubId); }
      catch (error) { throw storageFailure('load', error); }
      invariant(raw, 'EXCEPTION_COMMIT_UNCERTAIN', 'The stored Hub could not be verified after the exceptional finalization.');
      const stored = parseHub(raw, 'The stored Hub could not be verified after the exceptional finalization.');
      const oldTask = current.tasks.find(task => task.id === taskId);
      invariant(oldTask?.pendingTransition?.id === pendingId && oldTask.pendingTransition.exceptionUnfinalized === exceptionId
        && oldTask.recordedTransition?.exception?.id === exceptionId, 'EXCEPTION_COMMIT_UNCERTAIN', 'The prepared exceptional admission changed during reconciliation.');
      if (isDeepStrictEqual(stored, current)) { this.uncertainHubs.delete(hubId); return 'prepared'; }
      const finalized = structuredClone(current);
      const task = finalized.tasks.find(value => value.id === taskId)!;
      delete task.pendingTransition!.exceptionUnfinalized;
      delete task.recordedTransition;
      if (task.autoMode?.pause !== undefined) delete task.autoMode.pause;
      finalized.revision = stored.revision;
      finalized.updatedAt = stored.updatedAt;
      invariant(stored.revision === current.revision + 1 && isDeepStrictEqual(stored, finalized), 'EXCEPTION_COMMIT_UNCERTAIN', 'The stored Hub does not match either expected exceptional admission state.');
      this.assertCrossHubOwnership(stored);
      this.hubs.set(hubId, stored);
      this.uncertainHubs.delete(hubId);
      this.changed();
      return 'finalized';
      } catch (error) {
        this.uncertainHubs.add(hubId);
        throw error;
      }
    });
  }

  private deps(): OperationDeps { return { id: this.id, now: this.now }; }

  /** Operation dependencies are exposed to a Hub facade so IDs and clocks stay injectable. */
  operationDeps(): OperationDeps { return this.deps(); }

  private async mutate<T>(run: () => Promise<T>): Promise<T> {
    if (this.disposed) throw new KanbanError('PLUGIN_DISPOSED', 'The Kanban repository is disposed.');
    if (this.mutationContext.getStore()?.active) throw new KanbanError('REENTRANT_TRANSACTION', 'A transaction cannot await another transaction on the same repository.');
    const execution = this.tail.then(() => run());
    this.tail = execution.then(() => undefined, () => undefined);
    return execution;
  }

  async close(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await this.tail;
    this.listeners.clear();
    await this.storage.close();
  }
}

/** One Hub-scoped facade over the repository. It owns no state and no write chain of its own. */
export class HubStore {
  constructor(private readonly repository: HubRepository, readonly hubId: string) {}

  /** Single-board compatibility view for the first board; the persisted HubState does not carry these aliases. */
  snapshot(): HubState & { schemaVersion: 2; workflow: Workflow; workflowYaml: string; settings: BoardSettings } {
    const hub = this.repository.requireHub(this.hubId);
    const board = hub.boards[0];
    return {
      ...structuredClone(hub),
      schemaVersion: 2 as const,
      workflow: structuredClone(board?.workflow ?? { name: 'Workflow', initialColumnId: '', columns: [], groups: [] }),
      workflowYaml: board?.workflowYaml ?? '',
      settings: this.repository.settingsView(),
    };
  }

  subscribe(listener: (state: HubState) => void): () => void {
    return this.repository.subscribe(() => listener(this.snapshot()));
  }

  transact<T>(change: (draft: HubState) => T | Promise<T>, expectedRevision?: number, beforeCommit?: () => void): Promise<T> {
    return this.repository.transact(this.hubId, change, expectedRevision, undefined, beforeCommit);
  }

  requireTask(taskId: string, state: HubState = this.snapshot()): HubTask { return operations.requireTask(state, taskId); }
  requireSchedule(scheduleId: string, state: HubState = this.snapshot()): HubSchedule { return operations.requireSchedule(state, scheduleId); }
  requireProject(projectId: string, state: HubState = this.snapshot()): Project { return operations.requireProject(state, projectId); }
  requireBoard(boardId: string, state: HubState = this.snapshot()): Board { return operations.requireBoard(state, boardId); }

  async saveProject(input: ProjectInput, expectedRevision?: number): Promise<Project> {
    return this.transact(draft => operations.saveProject(draft, input, this.deps()), expectedRevision);
  }
  async deleteProject(projectId: string, expectedRevision?: number): Promise<Project> {
    return this.transact(draft => operations.deleteProject(draft, projectId, this.deps()), expectedRevision);
  }
  /** Acknowledge a received identity without a project, or restore it. */
  async dismissProject(projectId: string, dismissed: boolean, expectedRevision?: number): Promise<Project> {
    return this.transact(draft => operations.dismissProject(draft, projectId, dismissed, this.deps()), expectedRevision);
  }

  async setProjectWorkspace(projectId: string, workspaceId: string, owned: boolean, admit?: () => Promise<void>): Promise<Project> {
    return this.transact(async draft => {
      await admit?.();
      return operations.setProjectWorkspace(draft, projectId, workspaceId, owned, this.deps());
    });
  }
  async setTaskWorktreeWorkspace(taskId: string, workspaceId: string, owned: boolean, admit?: () => Promise<void>): Promise<HubTask> {
    return this.transact(async draft => {
      await admit?.();
      return operations.setTaskWorktreeWorkspace(draft, taskId, workspaceId, owned, this.deps());
    });
  }
  /**
   * Create one task. `id` and `attachments` are supplied by a caller that already
   * stored the bytes under that identity, so the task is created carrying the files
   * in the same mutation; omitted, the domain allocates the id and records nothing.
   */
  async createTask(input: NewTask & { id?: string; attachmentRecords?: readonly TaskAttachment[] }, options: { startFirstExecution?: boolean; coordinationPlanId?: string } = {}): Promise<HubTask> {
    return this.transact(draft => {
      const boardId = input.boardId ?? draft.boards[0]?.id;
      invariant(boardId, 'BOARD_NOT_FOUND', 'The Hub has no board.');
      // Absolute paths are the host's to resolve; the domain records metadata only.
      const { attachments: _paths, id, attachmentRecords, coordinationPlanId, ...rest } = input;
      return operations.createTask(draft, { ...rest, boardId, ...(id === undefined ? {} : { id }), ...(attachmentRecords === undefined ? {} : { attachments: attachmentRecords }) }, this.deps(), { ...options, ...(coordinationPlanId === undefined ? {} : { coordinationPlanId }) });
    });
  }
  async dismissWorktree(taskId: string): Promise<HubTask> {
    return this.transact(draft => operations.dismissWorktree(draft, taskId, this.deps()));
  }
  async addTaskAttachments(taskId: string, attachments: readonly TaskAttachment[]): Promise<HubTask> {
    return this.transact(draft => {
      const task = operations.requireTask(draft, taskId);
      for (const attachment of attachments) operations.addTaskAttachmentRecord(task, attachment);
      task.updatedAt = this.deps().now();
      draft.updatedAt = task.updatedAt;
      return task;
    });
  }
  async removeTaskAttachment(taskId: string, attachmentId: string): Promise<TaskAttachment> {
    return this.transact(draft => operations.removeTaskAttachmentRecord(draft, taskId, attachmentId, this.deps()));
  }
  /**
   * Apply one task edit as a single mutation: optional text, the attachments to add,
   * and the attachment identities to drop. Doing it in one transaction means a stale
   * revision or an unknown identity rejects the whole edit, so the card can never end up
   * with the additions of an edit whose removals failed.
   *
   * @param taskId - the task being edited.
   * @param patch - title and description changes, if any.
   * @param additions - attachment records whose bytes are already stored.
   * @param removals - attachment identities to drop from the record.
   * @param expectedRevision - the revision the caller reviewed.
   * @returns the updated task and the records that were removed.
   */
  async applyTaskEdit(taskId: string, patch: TaskTextPatch, additions: readonly TaskAttachment[], removals: readonly string[], expectedRevision?: number): Promise<{ task: HubTask; removed: TaskAttachment[] }> {
    return this.transact(draft => {
      let removed: TaskAttachment[] = [];
      if (removals.length > 0) {
        removed = removals.map(attachmentId => operations.removeTaskAttachmentRecord(draft, taskId, attachmentId, this.deps()));
      }
      if (additions.length > 0) {
        const task = operations.requireTask(draft, taskId);
        for (const attachment of additions) operations.addTaskAttachmentRecord(task, attachment);
        task.updatedAt = this.deps().now();
      }
      if (patch.title !== undefined || patch.description !== undefined) operations.editTask(draft, taskId, patch, this.deps());
      return { task: operations.requireTask(draft, taskId), removed };
    }, expectedRevision);
  }
  async editTask(taskId: string, patch: TaskTextPatch, expectedRevision?: number): Promise<HubTask> {
    return this.transact(draft => operations.editTask(draft, taskId, patch, this.deps()), expectedRevision);
  }
  async setAutoMode(taskId: string, enabled: boolean): Promise<HubTask> {
    return this.transact(draft => operations.setAutoMode(draft, taskId, enabled, this.deps()));
  }
  async pauseAutoMode(taskId: string, pause: AutoModePause, expectedColumnId?: string): Promise<HubTask> {
    return this.transact(draft => operations.pauseAutoMode(draft, taskId, pause, this.deps(), expectedColumnId));
  }
  /** Record the pause the agent requested, or report the task unchanged when auto mode is disabled. */
  async pauseTask(taskId: string, reason: string): Promise<HubTask> {
    return this.transact(draft => operations.pauseTask(draft, taskId, reason, this.deps()));
  }
  /** Resume a paused task: both pause records are cleared and auto mode keeps its setting. */
  async resumeTask(taskId: string): Promise<HubTask> {
    return this.transact(draft => operations.resumeTask(draft, taskId, this.deps()));
  }
  /** Record or clear the transition the task follows at the end of its next completed turn. */
  async recordTransition(taskId: string, columnId: string | undefined, reason: unknown, parameters?: unknown): Promise<HubTask> {
    return this.transact(draft => operations.recordTransition(draft, taskId, columnId, reason, parameters, this.deps()));
  }
  async addSession(taskId: string, sessionId: string, expectedEffectiveCwd?: string, agent?: string, fallback?: AgentModelFallback, admit?: () => Promise<void>): Promise<HubTask> {
    return this.transact(async draft => {
      await admit?.();
      return operations.addSession(draft, taskId, sessionId, this.deps(), expectedEffectiveCwd, agent, fallback);
    });
  }
  async closeSession(taskId: string, sessionId: string): Promise<HubTask> {
    return this.transact(draft => operations.closeSession(draft, taskId, sessionId, this.deps()));
  }
  async reopenSession(taskId: string, sessionId: string, admit?: () => Promise<void>): Promise<HubTask> {
    return this.transact(async draft => {
      await admit?.();
      return operations.reopenSession(draft, taskId, sessionId, this.deps());
    });
  }

  async saveNote(taskId: string, input: NoteInput): Promise<Note> {
    return this.transact(draft => operations.saveNote(draft, taskId, input, this.deps()));
  }
  /** Create or replace one schedule and return its stored record. */
  async saveSchedule(input: operations.ScheduleInput, expectedRevision?: number): Promise<HubSchedule> {
    return this.transact(draft => operations.saveSchedule(draft, input, this.deps()), expectedRevision);
  }
  async deleteSchedule(scheduleId: string, expectedRevision?: number): Promise<HubSchedule> {
    return this.transact(draft => operations.deleteSchedule(draft, scheduleId, this.deps()), expectedRevision);
  }
  async setScheduleEnabled(scheduleId: string, enabled: boolean, expectedRevision?: number): Promise<HubSchedule> {
    return this.transact(draft => operations.setScheduleEnabled(draft, scheduleId, enabled, this.deps()), expectedRevision);
  }
  async deleteNote(taskId: string, noteId: string): Promise<Note> {
    return this.transact(draft => operations.deleteNote(draft, taskId, noteId, this.deps()));
  }
  /** The Hub that owns one coordination plan, or a refusal naming the plan. */
  private hubOfPlan(planId: string): string {
    const hubId = this.repository.planOwnerHub(planId);
    invariant(hubId !== undefined, 'PLAN_NOT_FOUND', 'Coordination plan does not exist.');
    return hubId;
  }
  async createCoordinationPlan(input: CoordinationPlanInput): Promise<CoordinationPlan> {
    const located = this.repository.requireTask(input.ownerTaskId);
    return this.transact(draft => createCoordinationPlan(draft, input, this.deps()));
  }
  async patchCoordinationPlan(planId: string, patch: CoordinationPlanPatch): Promise<CoordinationPatchResult> {
    const hubId = this.hubOfPlan(planId);
    return this.repository.hub(hubId).transact(draft => patchCoordinationPlan(draft, planId, patch, this.deps()));
  }
  async startCoordinationPlan(planId: string, input: CoordinationStartInput): Promise<CoordinationPlan> {
    const hubId = this.hubOfPlan(planId);
    return this.repository.hub(hubId).transact(draft => startCoordinationPlan(draft, planId, input, this.deps()));
  }
  async stopCoordinationPlan(planId: string, input: CoordinationStopInput = {}): Promise<CoordinationStopResult> {
    const hubId = this.hubOfPlan(planId);
    return this.repository.hub(hubId).transact(draft => stopCoordinationPlan(draft, planId, input, this.deps()));
  }
  async finishCoordinationWork(taskId: string): Promise<CoordinationFinishResult> {
    const located = this.repository.requireTask(taskId);
    const hubId = located.hubId;
    const { result } = await this.repository.hub(hubId).transact(draft => finishCoordinationWork(draft, taskId, this.deps()));
    return result;
  }
  async settleCoordinationWake(planId: string, activationId: string, taskId: string, sessionId?: string): Promise<boolean> {
    const hubId = this.hubOfPlan(planId);
    return this.repository.hub(hubId).transact(draft => settleCoordinationWake(draft, planId, activationId, taskId, sessionId));
  }
  async settleCoordinationHalt(planId: string, stopId: string, taskId: string, sessionId?: string): Promise<boolean> {
    const hubId = this.hubOfPlan(planId);
    return this.repository.hub(hubId).transact(draft => settleCoordinationHalt(draft, planId, stopId, taskId, sessionId));
  }
  /** The plan record, read-only, without dispatching anything. */
  coordinationPlan(planId: string): { hubId: string; plan: CoordinationPlan } | undefined {
    return this.repository.planRecord(planId);
  }
  /** Record the entry fact a synthesized stage entry established outside a placement. */
  async recordCoordinationEntry(taskId: string): Promise<void> {
    const located = this.repository.requireTask(taskId);
    await this.repository.hub(located.hubId).transact(draft => {
      const task = draft.tasks.find(value => value.id === taskId);
      const board = task && draft.boards.find(value => value.id === task.boardId);
      if (!task || !board) return;
      recordCoordinationEntry(draft, board, task, this.deps().now());
    });
  }
  async settleCoordinationRelease(releaseId: string, outcome: CoordinationRelease['outcome'], sessionId?: string): Promise<CoordinationRelease | undefined> {
    const hubId = this.repository.releaseOwnerHub(releaseId);
    if (hubId === undefined) return undefined;
    return this.repository.hub(hubId).transact(draft => settleCoordinationRelease(draft, releaseId, outcome, sessionId));
  }
  async addBoard(name: string): Promise<Board> { return this.transact(draft => operations.addBoard(draft, name, this.deps())); }
  async renameBoard(boardId: string, name: string, expectedRevision?: number): Promise<Board> {
    return this.transact(draft => operations.renameBoard(draft, boardId, name, this.deps()), expectedRevision);
  }
  async deleteBoard(boardId: string, expectedRevision?: number): Promise<Board> {
    return this.transact(draft => operations.deleteBoard(draft, boardId, this.deps()), expectedRevision);
  }
  async saveBoardWorkflow(boardId: string, yaml: string, expectedRevision?: number): Promise<Workflow> {
    return this.transact(draft => operations.saveBoardWorkflow(draft, boardId, yaml, this.deps()), expectedRevision);
  }
  /** Replace one board's project scope; an absent list allows every project of the Hub. */
  async setBoardProjectScope(boardId: string, projectKeys: readonly string[] | undefined, expectedRevision?: number): Promise<Board> {
    return this.transact(draft => operations.setBoardProjectScope(draft, boardId, projectKeys, this.deps()), expectedRevision);
  }
  async editBoardWorkflow(boardId: string, edits: readonly WorkflowTextEdit[], expectedRevision?: number): Promise<Board> {
    return this.transact(draft => {
      operations.editBoardWorkflow(draft, boardId, edits, this.deps());
      return operations.requireBoard(draft, boardId);
    }, expectedRevision);
  }
  async setWorkflow(yaml: string, expectedRevision?: number): Promise<Workflow> {
    return this.transact(draft => {
      const board = draft.boards[0];
      invariant(board, 'BOARD_NOT_FOUND', 'The Hub has no board.');
      return operations.saveBoardWorkflow(draft, board.id, yaml, this.deps());
    }, expectedRevision);
  }
  async rename(name: string, expectedRevision?: number): Promise<HubState> {
    return this.transact(draft => { operations.renameHub(draft, name, this.deps()); return draft; }, expectedRevision);
  }
  private deps(): OperationDeps { return this.repository.operationDeps(); }
}
