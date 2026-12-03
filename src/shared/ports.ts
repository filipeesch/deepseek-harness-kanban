import type { BoardState, ConversationFacts, CreateWorktree, GitProject, HubState, KanbanMeta, ProjectLocation, SessionArtifactLocation } from './types.js';
import type { TaskMessageDelivery } from './task-message.js';
import type { ConversationIdleReport } from './conversation-idle.js';
export interface StateStorage { load(): Promise<unknown | null>; save(state: BoardState): Promise<void> }
/** Durable Hub-record storage. The adapter owns the DSH domain; the repository owns the write chain. */
export interface HubStorage {
  /** After a rejected save, loadAll reads authoritative durable state or throws; a domain cache does not qualify. */
  readonly verifiedReadAfterFailedSave?: true;
  loadAll(): Promise<{ hubs: HubState[]; meta: KanbanMeta }>;
  /** The storage owns `state`: the caller passes a copy it never touches again, so an adapter keeps it without copying. */
  saveHub(state: HubState): Promise<void>;
  deleteHub(id: string): Promise<void>;
  saveMeta(meta: KanbanMeta): Promise<void>;
  close(): Promise<void>;
}
/** Read-only access to the legacy single-board document used for one-time migration. */
export interface LegacyStateReader {
  read(): Promise<BoardState>;
  close(): Promise<void>;
}
export interface WorkspaceInfo { id: string; path: string; title: string; sessionIds: string[]; hidden: boolean }
export interface WorkspaceEnsureOptions { title?: string; hidden?: boolean; admit?: () => Promise<void> }
export interface WorkspacePort {
  /** Best-effort host capability; `setHidden` is safe to call and no-ops when the host cannot hide. */
  readonly supportsHidden: boolean;
  ensure(path: string, options?: WorkspaceEnsureOptions): Promise<{ workspace: WorkspaceInfo; owned: boolean }>;
  get(id: string): WorkspaceInfo | undefined;
  setHidden(id: string, hidden: boolean): Promise<void>;
  delete(id: string): Promise<void>;
}
export interface SessionLineage { sessionId: string; parentSessionId?: string; origin?: 'subagent' }
export interface SessionDirectory { sessionId: string; directory: string }
export interface SessionTopology { related: SessionDirectory[]; lineage: SessionLineage[] }
/** Read-only view used by ownership-sensitive cleanup; no execution or mutation. */
export interface SessionTopologyPort {
  /** Include related directories when `within` is set; lineage is always global. */
  topology(within?: string): Promise<SessionTopology>;
}
/** The final plugin-owned check one archive submission accepts. */
export interface SessionArchiveOptions {
  /**
   * Run after the awaited idleness read and immediately before the durable archive
   * mutation, so a pass interrupted during that read cannot still archive.
   */
  readonly beforeMutation?: () => void;
}

/** One stage instruction admitted to a conversation as a plugin-sourced context message. */
export interface StageInstructionDelivery {
  /** Stable delivery identity; a repeated identity is never delivered twice. */
  readonly requestId: string;
  /** Model-facing text: the orientation block, the entry instruction, then the declared reason, the scripted handoff, and the transition briefing when they apply. */
  readonly text: string;
  /** One-line account the collapsed message row shows. */
  readonly summary: string;
  /** The stage entry this delivery follows; absent for a task that has none. Recorded on the durable source. */
  readonly entryId?: string;
  /** The stage the instruction belongs to; present with the entry identity. */
  readonly columnId?: string;
  /** Final synchronous authority check immediately before native enqueue. Never serialized. */
  readonly assertCurrent?: () => void;
  /**
   * Compose the model-facing content again from the live workflow and task, called
   * synchronously right after the final authority check so an edit that kept the entry
   * still reaches the message. Never serialized.
   */
  readonly refresh?: () => StageInstructionDelivery;
}
/**
 * One part of a person-authored prompt a plugin surface admits.
 *
 * Text and uploaded file receipts are the same parts the native prompt accepts, so an
 * answer that cites files is admitted whole instead of being split across a client call
 * and a host record.
 */
export type HumanPromptPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'file'; readonly receiptId: string };
export type HumanPromptContent = readonly HumanPromptPart[];

export interface SessionPort extends SessionTopologyPort {
  create(projectPath: string, workspaceId?: string, admit?: () => Promise<void>): Promise<string>;
  /** Raw recorded native directory; recovery must still see a missing current worktree. */
  directory(sessionId: string): Promise<string>;
  /** Fail closed unless the expected canonical directory exists and the native effective directory resolves to it. Never recover or grant access. */
  validateDirectory(sessionId: string, expected: string): Promise<void>;
  setDirectory(sessionId: string, directory: string, signal?: AbortSignal, admit?: () => Promise<void>): Promise<void>;
  isIdle(sessionId: string): Promise<boolean>;
  /** The same verdict with the bounded facts behind it; absent keeps only the boolean contract. */
  idleReport?(sessionId: string): Promise<ConversationIdleReport>;
  /** Cancel a background job owned by this conversation; absent when the host exposes no job registry. */
  cancelJob?(sessionId: string, jobId: string): Promise<'requested' | 'already-finished'>;
  send(sessionId: string, text: string, requestId?: string): Promise<void>;
  /**
   * Admit one message the person authored through a plugin surface.
   *
   * It is a queued ordinary human prompt, so it counts as user work while it waits and is
   * delivered as the person's message. Unlike {@link send}, the host does not claim it as
   * its own work; a queued revision request must remain observable as pending user input.
   */
  sendHumanPrompt(sessionId: string, content: HumanPromptContent, requestId: string): Promise<void>;
  /** Set one conversation's native title; absent when the host exposes no rename. */
  title?(sessionId: string, title: string, admit?: () => Promise<void>): Promise<void>;
  /** Deliver one stage instruction as a plugin-sourced message that starts the turn. */
  deliverStageInstruction(sessionId: string, delivery: StageInstructionDelivery): Promise<void>;
  archive(sessionId: string, options?: SessionArchiveOptions): Promise<void>;
  /** Native execution facts: running agents, background work, pending interaction, and the last settled turn. */
  facts(sessionId: string): Promise<ConversationFacts>;
  /**
   * Whether the exact prompt identity is still queued in the native inbox.
   *
   * Unlike {@link facts}, this distinguishes the host's own request from an unrelated
   * queued prompt. Absent or undefined means the host cannot tell, so the caller keeps
   * its hold instead of guessing that the prompt is gone.
   */
  promptQueued?(sessionId: string, requestId: string): boolean | undefined;
  /** Read-only artifact metadata for a diagnosis; absent when the host exposes no stat. */
  locate?(sessionId: string): Promise<SessionArtifactLocation | undefined>;
  /** Whether this host currently holds the Session live in memory; absent reports not live. */
  live?(sessionId: string): boolean;
  /** Includes cold sessions' projected effective directories where available. */
  directories(within?: string): Promise<Array<{ sessionId: string; directory: string }>>;
}
export interface GitTree { path: string; branch: string; dirty: boolean; commonDirectory: string }
/** One registered linked worktree of a repository, as Git currently reports it. */
export interface RegisteredWorktree {
  path: string;
  locked: boolean;
  /** Git reports the registration as prunable: its directory no longer exists. */
  prunable: boolean;
}
/**
 * One operation's resolved repository facts: the Git root, the project path inside
 * it, the common directory, and the registered worktrees. An operation reuses it
 * instead of resolving the same facts inside every Git call.
 */
export interface GitRepository {
  readonly project: GitProject;
  readonly root: string;
  readonly projectPath: string;
  readonly commonDirectory: string;
  /** Registered worktrees, resolved once per operation and refreshed after a mutation. */
  registered(): Promise<readonly RegisteredWorktree[]>;
  /** Drop the cached registration after a Git worktree mutation. */
  invalidate(): void;
}
export interface GitPort {
  /** Resolve one operation's repository facts. */
  resolve(project: GitProject, sessionIds: string[], signal?: AbortSignal): Promise<GitRepository>;
  branches(project: GitProject, sessionIds: string[], repository?: GitRepository): Promise<string[]>;
  /** The commit a creation will check out for a source ref, resolved before the write is armed. */
  sourceCommit(project: GitProject, sourceBranch: string, sessionIds: string[], repository?: GitRepository): Promise<string>;
  /** The commit a local branch points at, or undefined when the branch does not exist. */
  branchTip(project: GitProject, branchName: string, sessionIds: string[], repository?: GitRepository): Promise<string | undefined>;
  /** Clear a registration whose directory is gone, targeting that exact path only. */
  clearRegistration(project: GitProject, path: string, sessionIds: string[], repository?: GitRepository): Promise<void>;
  inspect(project: GitProject, path: string, sessionIds: string[], repository?: GitRepository): Promise<GitTree>;
  /** Whether the checkout has tracked or untracked local changes. */
  localChanges(project: GitProject, path: string, sessionIds: string[], repository?: GitRepository): Promise<boolean>;
  /**
   * Refuse a checkout that may not be removed: an unsafe target, an unregistered
   * directory, or a locked worktree. It reads no working-tree state, so it is the
   * refusal a destructive operation decides before it mutates anything else.
   */
  assertRemovable(project: GitProject, path: string, sessionIds: string[], repository?: GitRepository): Promise<void>;
  create(project: GitProject, request: CreateWorktree, sessionIds: string[], signal?: AbortSignal, repository?: GitRepository, options?: { sourceCommit?: string; beforeWrite?: () => void | Promise<void> }): Promise<GitTree>;
  remove(project: GitProject, path: string, discardChanges: boolean, sessionIds: string[], signal?: AbortSignal, repository?: GitRepository, options?: { verifiedClean?: boolean }): Promise<void>;
  /** Best-effort repair of moved linked worktrees; returns after the repository admin files were repaired. */
  repair(project: GitProject, worktreePaths: string[], sessionIds: string[], signal?: AbortSignal, repository?: GitRepository): Promise<void>;
  assertPolicy(project: GitProject, paths: string[], sessionIds: string[], access: GitAccess): Promise<void>;
  projectDirectory(project: GitProject, worktreeRoot?: string): Promise<string>;
}
/** Non-persistent inspection of a folder for project registration. */
export interface ProjectProbe {
  inspect(path: string): Promise<ProjectLocation>;
}
export interface CommandResult { exitCode: number; stdout: string; stderr: string }
/**
 * How long one Git invocation may run. The executor owns the values: a ref read is
 * short, while a command that touches a checkout's working tree costs what the
 * repository costs.
 */
export type GitDeadline = 'read' | 'tree' | 'write';
/**
 * The file effect one Git invocation or policy check needs. A read and a write run
 * under every participating conversation's own policy; with no conversation, a read runs
 * under the default policy rooted at the Git root and a write runs with full access. A worktree add, remove, or repair targets a path that
 * usually lives outside every conversation's workspace, so it runs without process
 * confinement and with repository-controlled hooks, fsmonitor, and filters disabled.
 */
export type GitAccess = 'read' | 'write' | 'worktree';
export interface GitExecutor {
  run(project: GitProject, args: string[], sessionIds: string[], signal?: AbortSignal, access?: GitAccess, deadline?: GitDeadline, admit?: () => void | Promise<void>): Promise<CommandResult>;
  assertPolicy(project: GitProject, paths: string[], sessionIds: string[], access: GitAccess): Promise<void>;
}

/** Cross-card message delivery into one resolved target conversation. */
export interface TaskMessageDeliveryPort {
  /** Deliver at most once per delivery identity; a repeated identity is skipped. */
  deliver(sessionId: string, delivery: TaskMessageDelivery): Promise<void>;
}
/**
 * The confined plan-file write a role with no general file tool reaches instead.
 * The adapter owns the sandbox policy and the canonical path identity, so a
 * caller cannot widen a plan write by asking for a mode, a root, or a path.
 */
export interface PlanFilePort {
  /** Create or replace one plan file under `plans/<segment>/` in the conversation workspace. */
  write(request: PlanFileWrite): Promise<PlanFileOutcome>;
  /** Apply literal replacements to an existing plan file, all or nothing. */
  patch(request: PlanFilePatch): Promise<PlanFileOutcome>;
}

/** One plan write. The path is already validated as a plan path by the domain rule. */
export interface PlanFileWrite {
  /** The calling conversation's agent; the adapter exchanges it for the workspace directory. */
  readonly agent: unknown;
  /**
   * The session whose recorded origin directory anchors the authority. A plan is
   * written under where the conversation was created, never under a directory the
   * model can change with the working-directory tool.
   */
  readonly session: unknown;
  /** Read that recorded origin directory, or undefined when it cannot be read. */
  readonly origin: (session: unknown) => string | undefined;
  /** Workspace-relative path of the plan file. */
  readonly relativePath: string;
  /** Complete Markdown content of the plan. */
  readonly content: string;
}

/** One plan patch, in the same path shape a write uses. */
export interface PlanFilePatch {
  /** The calling conversation's agent; the adapter exchanges it for the workspace directory. */
  readonly agent: unknown;
  /**
   * The session whose recorded origin directory anchors the authority. A plan is
   * written under where the conversation was created, never under a directory the
   * model can change with the working-directory tool.
   */
  readonly session: unknown;
  /** Read that recorded origin directory, or undefined when it cannot be read. */
  readonly origin: (session: unknown) => string | undefined;
  /** Workspace-relative path of the plan file. */
  readonly relativePath: string;
  /** Literal replacements applied in order; each must match exactly once in the file. */
  readonly edits: readonly PlanEditRequest[];
}

/** One literal replacement of a plan patch. */
export interface PlanEditRequest { readonly old: string; readonly new: string }

/** What one plan write reported. */
export interface PlanFileOutcome {
  /** Whether the call created the file or replaced it. */
  readonly operation: 'create' | 'update';
  /** Absolute path of the file in the workspace, for the model-facing result. */
  readonly path: string;
}