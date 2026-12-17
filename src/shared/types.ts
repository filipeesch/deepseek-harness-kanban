import type { ScriptedDefinition, ScriptedControl, ScriptedHandoff, ScriptedStageReview, ScriptedSummary, ScriptedVariablesView, TaskStageEntry } from './scripted.js';
export type { ScriptedDefinition, ScriptedControl, ScriptedHandoff, ScriptedStageReview, ScriptedSummary, ScriptedVariablesView, TaskStageEntry } from './scripted.js';
import type { CoordinationBoardView, CoordinationHold, CoordinationState } from './coordination.js';
export type { CoordinationBoardView } from './coordination.js';
import type { NewTask } from './task-creation.js';
import type { TaskHistoryEntry } from './task-history.js';

export type { NewTask, TaskHistoryEntry };

export const DATA_VERSION = 2 as const;
/** How a project answers the worktree decision its tasks face before their first execution. */
export const WORKTREE_POLICIES = ['ask', 'always', 'never'] as const;
export type WorktreePolicy = (typeof WORKTREE_POLICIES)[number];
export interface Problem { code: string; message: string; details?: Record<string, unknown> }
/** One project location as it is recorded before, and applied as, a relocation target. */
export interface ProjectLocationPaths { projectPath: string; gitRootPath?: string; defaultBranch?: string }
/** Observable step of a recorded project relocation. */
export type ProjectRelocationPhase = 'queued' | 'preflight' | 'waiting' | 'migrating' | 'worktrees' | 'sessions' | 'workspace' | 'failed';
/** The durable relocation journal stored on the project it repairs. */
export interface ProjectRelocation {
  id: string;
  request: { from: ProjectLocationPaths; to: ProjectLocationPaths & { name: string } };
  phase: ProjectRelocationPhase;
  error?: Problem;
  /** Conversations whose directory change was already committed. */
  migratedSessionIds: string[];
  /** Set once a durable project or task change was applied; cancellation is no longer offered. */
  started: boolean;
  createdAt: string;
}
/** The fields every project carries, whatever its kind. */
export interface ProjectBase {
  id: string; name: string;
  /** Stable local identity across boards and installations; unique within its Hub. */
  projectKey: string;
  /**
   * The key this Hub's boards, its published configuration, and an exported document name
   * the project by; absent means the local key. Kept on this installation: it is never part
   * of a published board and never received from a team layout.
   */
  publishedKey?: string;
  gitRootPath?: string; defaultBranch?: string; workspaceId?: string; workspaceOwned?: boolean;
  /**
   * Absent means Ask. Kept on this installation: it is never part of a published board and is
   * never received from a team layout.
   */
  worktreePolicy?: WorktreePolicy;
  /** Absent means no relocation is recorded. */
  operation?: ProjectRelocation;
}
/** A project registered in a Hub, with the directory its tasks use. */
export interface RegisteredProject extends ProjectBase { projectPath: string; origin?: undefined }
/** A project that exists only because a received board names its key; it has no directory until adopted. */
export interface PublishedProject extends ProjectBase {
  origin: 'published';
  projectPath?: undefined;
  /** Set when this installation acknowledged the identity without a project; it stays hidden until restored. */
  dismissed?: boolean;
}
export type Project = RegisteredProject | PublishedProject;
/** A project whose Git root is known; required by every Git and worktree operation. */
export type GitProject = RegisteredProject & { gitRootPath: string };
/** Non-persistent result of inspecting a folder for project registration. */
export type ProjectLocation =
  | { kind: 'git'; projectPath: string; gitRootPath: string; defaultBranch?: string }
  | { kind: 'folder'; projectPath: string };
/** How a board opens: the column board or the workflow diagram. */
export type WorkflowView = 'board' | 'workflow'
/** An authored diagram position for one stage, in diagram coordinates. */
export interface StagePosition { x: number; y: number }
/** One authored transition target and the condition under which it is followed. */
export type TransitionRule = { to: string; when?: string }
/** An authored minimum size for one stage, in diagram pixels. */
export interface StageSize { width: number; height: number }
/** One authored decision option: a stable identity, the copy a person reads, and its destination. */
export interface DecisionOption {
  /** Stable identity recorded with the choice; renaming the title does not change it. */
  id: string;
  title: string;
  /** Optional Markdown explanation shown beside the title. */
  description?: string;
  /** The stage this option routes the task to. */
  to: string;
}
/** Authored decision behavior: a question, optional context, and the options a person chooses from. */
export interface DecisionDefinition {
  question: string;
  /** Optional Markdown context shown above the question. */
  context?: string;
  options: DecisionOption[];
}
export interface Column {
  id: string; name: string; description?: string; onEnterPrompt?: string; allowedTransitions?: TransitionRule[]; scripted?: ScriptedDefinition; decision?: DecisionDefinition;
  /**
   * The agent this stage's entry instruction runs with; absent keeps the board's main
   * conversation. An identifier the document does not declare is an invalid workflow.
   */
  agent?: string;
  /**
   * Stable stage identity, allocated when the stage first enters a published workflow and
   * preserved across identifier renames. Absent on a board that was never published.
   */
  key?: string;
  /** Absent means the diagram places the stage automatically. */ position?: StagePosition;
  /** Absent means the stage renders at the accepted minimum size. */ size?: StageSize;
}
export interface ColumnGroup { id: string; name: string; columnIds: string[] }
/** One destination's condition, edited without rewriting the stage's whole destination list. */
export interface TransitionCondition {
  /** The destination whose condition changes; it must be another stage of the board. */
  readonly to: string;
  /** The new condition; `null` removes it, and the destination then carries no condition. */
  readonly when: string | null;
}
/** The stage fields one stage edit may change; an absent field is left as authored. */
export interface StagePatch {
  scripted?: ScriptedDefinition | null;
  /** The stage's decision configuration; `null` clears it, absent leaves it as authored. */
  decision?: DecisionDefinition | null;
  /** New display name; absent leaves the name as authored. */
  name?: string;
  /** The agent the stage runs with; `null` returns it to the main conversation. */
  agent?: string | null;
  /** New stage description; `null` clears it, absent leaves it as authored. */
  description?: string | null;
  /** New entry instruction; `null` clears it, absent leaves it as authored. */
  onEnterPrompt?: string | null;
  /** `true` makes this stage the workflow's initial stage; absent leaves the initial stage as authored. */
  initial?: true;
  /** Allowed transition targets; `null` allows any stage, an empty list permits none. */
  allowedTransitions?: TransitionRule[] | null;
  /**
   * One destination's condition. It never travels with `allowedTransitions`, because
   * the two would describe the same list twice: the host rejects a patch carrying both.
   */
  transitionCondition?: TransitionCondition;
  /** New stage identifier; absent keeps the identifier. */
  id?: string;
}
/** One of the four sides of a stage boundary that a connection can touch. */
export type StageSide = 'top' | 'right' | 'bottom' | 'left'
/** The axis an adjustable connection segment runs along. */
export type ConnectionAxis = 'x' | 'y'
/** One authored touch point on a stage boundary: a side and one of its five points. */
export interface ConnectionAnchor { side: StageSide; at: number }
/** One authored displacement of an adjustable connection segment, relative to the automatic route. */
export interface ConnectionSegmentOffset { axis: ConnectionAxis; offset: number }
/** One authored connection layout, identified by its source and target stage. */
export interface ConnectionLayout { from: string; to: string; source?: ConnectionAnchor; target?: ConnectionAnchor; segments?: ConnectionSegmentOffset[] }
/** The agent identifier every document can resolve, declared or implied by the legacy fields. */
export const MAIN_AGENT_ID = 'main';
/**
 * One agent a board's workflow declares. `main` is always resolvable: when the document
 * authors no `agents.main`, the legacy root fields and the board metadata describe it.
 * An absent preset means the host default; an absent model keeps the board's model.
 */
export interface WorkflowAgent { id: string; name: string; preset?: string; model?: ModelSelection }
export interface Workflow { name: string; description?: string; initialColumnId: string; columns: Column[]; groups: ColumnGroup[]; /** Absent means the board opens the column board. */ defaultView?: WorkflowView; /** The legacy model of the main agent, authored `model`; agents.main.model takes precedence. */ model?: ModelSelection; /** The legacy preset of the main agent, authored `agent_preset`; agents.main.preset takes precedence. */ agentPreset?: string; /** The agents this board declares; `main` is always resolvable and every stage agent is declared here. */ agents?: WorkflowAgent[]; /** The MCP servers and tools every conversation of the board may use; absent keeps every server visible and an empty list keeps none. */ mcp?: string[]; /** Authored connection layouts; an absent entry keeps the automatic route. */ connections?: ConnectionLayout[] }
export interface Worktree { path: string; branch: string; owned: boolean; status: 'preparing' | 'ready' | 'error'; error?: Problem }
export interface CreateWorktree { mode: 'new' | 'existing'; path: string; branchName: string; sourceBranch?: string }
/**
 * A creation request as a caller may state it. New-branch creation may omit the
 * branch and destination, in which case the host derives the collision-free title
 * defaults at creation time. Existing-branch creation always states both.
 */
export interface CreateWorktreeInput { mode: 'new' | 'existing'; path?: string; branchName?: string; sourceBranch?: string }
/**
 * The host-derived default for a new worktree. `unavailable` is a real derivation
 * failure (an invalid path or exhausted names), never an unconfigured base path.
 */
export type WorktreeDefaults =
  | { kind: 'derived'; branchName: string; path: string; sourceBranch?: string }
  | { kind: 'unavailable'; reason: Problem };
/**
 * The start a tool-created card queued for its initial instructed entry. It is
 * linked to the persisted entry the creation used, so a later move or instruction
 * edit cannot make the host dispatch that instruction into a replacement entry.
 */
export interface FirstStartRecord {
  columnId: string;
  enteredAt: number;
  /** The exact instruction the creation reviewed; a later edit is refused, not resent. */
  instruction: string;
  /** The native delivery identity exactly this attempt admitted, recorded before the send. */
  deliveryId: string;
  status: 'pending' | 'dispatched' | 'failed';
  /** The conversation the instruction was admitted to; present after a dispatch. */
  sessionId?: string;
  error?: Problem;
  /** When the record last changed. */
  at: string;
}
/**
 * One stage entry the card already made whose delivery a plan withholds: the destination
 * instruction, held messages, plan context, and script run wait until the gate's
 * milestones are proven and a slot is free. It is local Hub state and is never shared.
 */
export interface HeldEntry {
  /** The stage entry this marker withholds; a different entry makes the marker stale. */
  entryId: string;
  columnId: string;
  /** Why the entry is held, with the plan, gate, revision, and missing milestones. */
  hold: CoordinationHold;
  /**
   * What the release delivers: `run` sends the destination instruction, `move` only
   * releases the entry's messages and leaves the instruction for an explicit run, and
   * `resume` delivers no instruction at all: a card resumed while the plan was over its
   * limit waits for a slot and is then told it may continue.
   */
  mode: 'run' | 'move' | 'resume';
  /** When the card started waiting; the queue key is the later of this and the last milestone. */
  since: string;
  /**
   * Why a `resume` marker exists: `milestone` when the plan marked a member that was blocked by the gate of
   * its own stage, so it returns ahead of members that never started. Absent for a card resumed after a pause.
   */
  cause?: 'milestone';
  /** The instruction a `run` release sends, as the transition admitted it. */
  text?: string;
  /** The native delivery identity a `run` release admits exactly once. */
  requestId?: string;
  /** The reason the declared transition carried, kept for the destination entry. */
  reason?: string;
  /** The source stage, kept so the transition note of a `run` release still names it. */
  fromColumnId?: string;
}
/** The first execution a planned creation retains until the reviewed plan releases it. */
export interface DeferredFirstExecution {
  planId: string;
  /** Whether the retained entry starts an agent instruction or a scripted control. */
  mode: 'agent' | 'scripted';
  columnId: string;
  enteredAt: number;
  /** The exact instruction the creation reviewed; present for an agent entry. */
  instruction?: string;
  /** The native delivery identity exactly one release admits, recorded before any send. */
  deliveryId: string;
  /** Held until the reviewed plan releases it; released for a scripted control to start. */
  status: 'held' | 'released' | 'started' | 'failed';
  sessionId?: string;
  error?: Problem;
  at: string;
}
/** What a creation receipt states about the first execution: it was queued, held by a plan, or none applies. */
export interface FirstExecutionReceipt { status: 'queued' | 'held' | 'not-applicable' }
/**
 * The creation-triggered start outcome a detailed card read reports. Dispatched
 * means native prompt admission accepted the instruction, not that the agent finished.
 */
export interface FirstExecutionOutcome { status: 'not-applicable' | 'pending' | 'dispatched' | 'failed'; error?: Problem; sessionId?: string }
export type OperationRequest =
  | ({ kind: 'create' } & CreateWorktree)
  | { kind: 'attach'; path: string }
  | { kind: 'remove'; discardChanges: boolean; expectedWorktreePath?: string | null; force?: boolean }
  | { kind: 'delete'; discardChanges: boolean; expectedWorktreePath?: string | null; force?: boolean }
  | { kind: 'return' };
export interface ContextOperation {
  id: string; request: OperationRequest;
  phase: 'queued' | 'waiting' | 'preflight' | 'git' | 'switching' | 'removing' | 'archiving' | 'failed';
  targetPath?: string; targetDirectory?: string;
  /** A checkout retained because a deletion kept it, with the reason it was kept. */
  retainedCheckoutPath?: string;
  /** Persisted beside `retainedCheckoutPath` so a resumed deletion reports the same reason. */
  retainedCheckoutReason?: RetainedCheckoutReason;
  previousDirectories: Record<string, string>; switchedSessionIds: string[];
  archivedSessionIds: string[]; gitCompleted: boolean; error?: Problem; createdAt: string;
  createAttempt?: CreateAttemptRecord;
}
/** What a failed creation left at its destination, as the host last observed it. */
export type CheckoutDirectoryState = 'absent' | 'empty' | 'present';
export type CheckoutRegistrationState = 'none' | 'orphan' | 'registered';
export interface CheckoutObservation {
  directory: CheckoutDirectoryState;
  registration: CheckoutRegistrationState;
  at: string;
  /** Ancestors the discard may remove, deepest first; empty without a configured base path. */
  parentCandidates: string[];
}
/**
 * The durable proof that this host invoked a worktree write at a destination that
 * was absent. It proves the write, never the registration.
 */
export interface CreateAttemptRecord {
  operationId: string; path: string; gitRootPath: string; branchName: string; mode: 'new' | 'existing'; absentBefore: true;
  /** The commit the attempt resolved before invoking Git; absent on an older journal. */
  sourceCommit?: string;
  /** The destination as the host last observed a failure. */
  observed?: CheckoutObservation;
  /** The retry reused the branch this attempt left instead of creating it again. */
  reusedBranch?: boolean;
}
/** Why a host advance exists: auto mode armed the completed turn, or the agent declared the transition it ends in. */
export type AdvanceOrigin = 'auto' | 'agent';
export interface PendingTransition { id: string; fromColumnId: string; columnId: string; mode: 'move' | 'run'; sessionId?: string; text?: string; /** Absent places the task at the start of the destination; `null` places it at the end; an id places it before that task. */ beforeTaskId?: string | null; worktreeRequest?: CreateWorktree; transitionOverride?: boolean; /** A prepared exceptional admission is never dispatchable before finalization. */ exceptionUnfinalized?: string; /** The decision a person made; present only for a decision stage's route. */ decision?: { optionId: string; note?: string; /** The stable identity of the destination the person saw. */ destinationIdentity: string }; status: 'waiting' | 'sending' | 'failed'; error?: Problem; /** Absent means a user-confirmed transition; `auto` is the turn-end advance of an auto-mode task and `agent` the advance of a transition the agent declared. */ origin?: AdvanceOrigin; /** The reason a declared transition carries, kept for the manual retry of a failed advance. */ reason?: string; /** Values supplied by a declared transition, carried into the destination entry. */ parameters?: Record<string, string>; /** The coordination gate retaining this requested entry, when one applies. */ coordination?: CoordinationHold; /** The entry was admitted by an automatic plan start rather than a source turn or a person. */ coordinationAutoStart?: boolean; /** The exact source entry the request was admitted for. */ sourceEntryId?: string; /** The stable destination stage the request was admitted for. */ destinationStageIdentity?: string }
/** Why auto mode is paused; only reasons that cannot be derived from the snapshot are recorded. */
export const AUTO_MODE_PAUSE_REASONS = ['turn-error', 'turn-blocked', 'turn-aborted', 'turn-max-tokens', 'advance-failed', 'transition-stale'] as const;
export type AutoModePauseReason = (typeof AUTO_MODE_PAUSE_REASONS)[number];
export interface AutoModePause { reason: AutoModePauseReason; at: string; message?: string }
/** A pause the agent requested: it suspends the automatic advance while auto mode stays enabled. */
export interface AutoModeHold { reason: string; at: string }
/** Per-task auto mode: arms the host advance on the next completed turn. */
export interface AutoModeState { enabled: boolean; pause?: AutoModePause; hold?: AutoModeHold }
/** One transition recorded for a task's current stage, the stage it was recorded for, and the reason the agent gave. */
export interface RecordedTransition { fromColumnId: string; columnId: string; at: string; exception?: { id: string; sessionId: string; turn: number; entryId: string }; /** Absent only on a recording stored before reasons existed; such a recording never arms an advance by itself. */ reason?: string; /** Values for the destination stage's declared parameters, applied when the entry is established. */ parameters?: Record<string, string> }
/** Why one conversation of a task exists beyond the main one: it was created for an agent. */
export interface ConversationRole {
  agent: string;
  /** The route the conversation was asked for and the one it runs on, when they differ. */
  modelFallback?: AgentModelFallback;
}
/**
 * One message a task holds for a later stage. It is local state: it is never published,
 * never shared, and it never counts as pending user work.
 */
export interface HeldMessage {
  /** Delivery identity: the sending conversation and the tool call it came from. */
  id: string;
  fromSessionId: string;
  /** The agent conversation the message is for; absent means the main conversation. */
  agent?: string;
  /** The stage whose first entry releases the message. */
  columnId: string;
  body: string;
  at: string;
}
/** Why a stage entry is being held instead of delivered, stated as a fact about its agent. */
export interface InstructionHold {
  code: 'agent-preset-unavailable';
  agent: string;
  /** The preset the workflow declared; absent when the agent authored none. */
  preset?: string;
}
/** The model route a conversation could not use, and the route it runs on instead. */
export interface AgentModelFallback {
  requested: ModelSelection;
  inUse?: ModelSelection;
}
export interface Task {
  stageEntry?: TaskStageEntry;
  scripted?: ScriptedControl;
  scriptedHandoff?: ScriptedHandoff;
  id: string; projectId: string; title: string; description: string; columnId: string; position: number;
  sessionIds: string[]; closedSessionIds: string[]; effectiveCwd: string;
  /** The agent each conversation of this task was created for; absent means the main conversation. */
  sessionRoles?: Record<string, ConversationRole>;
  /** Messages held for a later stage, in arrival order; absent means none. */
  heldMessages?: HeldMessage[];
  /** Identities of held messages already delivered, so a replayed call never requeues one. */
  releasedMessages?: string[];
  worktree: Worktree | null; operation: ContextOperation | null; pendingTransition?: PendingTransition;
  /** The task has recorded a choice to continue in its base project instead of creating a worktree. */
  worktreeDismissed?: boolean;
  /** The current instructed-stage entry whose card action has not been satisfied by a prompt. */
  instructionPending?: { columnId: string; enteredAt: number; hold?: InstructionHold };
  /**
   * One committed stage-instruction change still waiting to reach this task's
   * responsible conversation. A later commit replaces it, and leaving the entry it
   * names invalidates it; nothing starts a turn to deliver it.
   */
  instructionUpdate?: InstructionUpdate;
  /** The first agent start a tool-created card queued for its initial instructed entry. */
  firstStart?: FirstStartRecord;
  /** A planned creation's first execution, retained until the reviewed Coordination Plan releases it. */
  deferredFirstStart?: DeferredFirstExecution;
  /** The destination entry a Coordination Plan holds: the card is placed, its instruction and context wait. */
  heldEntry?: HeldEntry;
  /** Opt-in host automatic advance; absent means disabled. */
  autoMode?: AutoModeState;
  /** The transition the model recorded for the current stage; discarded when the stage changes. */
  recordedTransition?: RecordedTransition;
  /** The ordered record of settled flow facts; absent means nothing has been recorded yet. */
  history?: TaskHistoryEntry[];
  /** The files this task carries; absent means no attachments. */
  attachments?: TaskAttachment[];
  /** Diagnostic-only checkouts left on disk; never an execution or cleanup target. */
  unclaimedWorktrees?: Array<{ path: string; branch: string; error: Problem }>;
  worktreeWorkspaceId?: string; worktreeWorkspaceOwned?: boolean;
  createdAt: string; updatedAt: string;
}
/**
 * Where one task attachment came from. The source decides nothing else: every
 * attachment is stored as a verbatim generic file.
 */
export const TASK_ATTACHMENT_ORIGINS = ['path', 'upload', 'clipboard'] as const;
export type TaskAttachmentOrigin = (typeof TASK_ATTACHMENT_ORIGINS)[number];
/**
 * One file kept by a task. The bytes live in the plugin's own directory; this
 * record is the metadata the board, the tools, and the task context read.
 */
export interface TaskAttachment {
  id: string;
  /** Display name: one sanitized path segment, never a client path. */
  name: string;
  /** Exact stored byte length. */
  bytes: number;
  origin: TaskAttachmentOrigin;
}
export interface Note { id: string; taskId: string; content: string; createdAt: string; updatedAt: string; tags?: string[] }
export interface BoardSettings { worktreeBasePath?: string }
export interface Board {
  /** Local-only stable associations; configuring a stage never publishes an identity. */
  localStageIdentities?: Record<string, string>;
  id: string; name: string; workflowYaml: string; workflow: Workflow;
  /** New-board default provenance. Absence on a legacy board means host default. */
  defaultPresetMode?: 'operator' | 'host';
  /** Absent means every project of the Hub may create tasks on this board; an empty list closes it to creation. */
  allowedProjectKeys?: string[];
  createdAt: string; updatedAt: string;
}
/** A task that belongs to a board. The legacy BoardState keeps plain Task for migration compatibility. */
export interface HubTask extends Task { boardId: string }
export interface HubState {
  id: string; name: string; revision: number;
  projects: Project[]; boards: Board[]; tasks: HubTask[]; notes: Note[];
  /** Local session schedules; absent on a Hub stored before the capability existed. */
  schedules?: HubSchedule[];
  /** Local coordination plans, entry facts, releases, and the inert retired links; absent before the capability existed. */
  coordination?: CoordinationState;
  createdAt: string; updatedAt: string;
}
/** One model route the host can name: a provider, a model, and optionally the effort to run it with. */
export interface ModelSelection { provider: string; model: string; reasoningEffort?: string }
/**
 * Why the host declined to put one conversation on a requested model.
 * `unavailable` means the route is not offered, `unsupported` means this host
 * cannot scope a model to one conversation, and `failed` means the host could
 * not be asked at all — a broken catalog read, an unreachable session, or a
 * selection the host rejected. The three stay distinct so each caller can
 * decide its own cost and the client can say something true about the cause.
 */
export type ModelApplyReason = 'unavailable' | 'unsupported' | 'failed';
/**
 * Why the host declined to put one conversation on a requested agent preset.
 * `unavailable` means the host does not offer that preset, `unsupported` means
 * this host cannot select a preset for one conversation, and `failed` means the
 * host could not be asked at all or refused the selection. The three stay
 * distinct so each caller can decide its own cost and the client can say
 * something true about the cause.
 */
export type PresetApplyReason = 'unavailable' | 'unsupported' | 'failed';
/** What became of a board's default agent preset when one of its conversations was created. */
export interface ConversationPresetOutcome {
  /** The preset identity the board named for its conversations. */
  requested: string;
  /** Whether the conversation starts on that preset rather than on the host default preset. */
  applied: boolean;
  /** Why the preset was left for the host default; absent when it applied. */
  reason?: PresetApplyReason;
}
/** The board defaults one conversation creation reported on its receipt. */
export interface ConversationCreationOutcome { model?: ConversationModelOutcome; preset?: ConversationPresetOutcome }
/** What became of a board's default model when one of its conversations was created. */
export interface ConversationModelOutcome {
  /** The route the board named for its conversations. */
  requested: ModelSelection;
  /** Whether the conversation starts on that route rather than on the deployment default. */
  applied: boolean;
  /** Why the route was left for the deployment default; absent when it applied. */
  reason?: ModelApplyReason;
  /** The deployment default the conversation runs on instead; absent when it applied or is unknown. */
  inUse?: ModelSelection;
}
/** One Hub-scoped session schedule. Stored in the Hub aggregate, never published. */
export interface HubSchedule {
  id: string; title: string; prompt: string; cron: string; timeZone: string; projectId: string;
  model?: ModelSelection; newConversation: boolean; archiveWhenIdle: boolean; enabled: boolean;
  createdAt: string; updatedAt: string;
}
/** How the latest occurrence of one schedule ended. */
export type ScheduleRunStatus = 'sent' | 'failed';
/** The JSON-safe failure reason kept on a schedule's last run. */
export interface ScheduleRunProblem { code: string; message: string; details?: Record<string, string | number | boolean> }
/** One schedule's most recent run, as the settings surface presents it. */
export interface ScheduleRunView { status: ScheduleRunStatus; at: string; manual: boolean; sessionId?: string; error?: ScheduleRunProblem; /** Set when the conversation could not be archived; delivery is unchanged. */ archiveError?: ScheduleRunProblem }
/** Runtime state of one schedule; it never changes the Hub revision. */
export interface ScheduleRuntimeView { running: boolean; lastRun?: ScheduleRunView }
/** Every schedule's runtime state for one Hub, keyed by schedule identity. */
export type HubScheduleRuntime = Record<string, ScheduleRuntimeView>
/** One adapter-owned reasoning effort offered for an exact model route. */
export interface ModelEffort { id: string; name: string }
/** One provider group in the model catalog offered to the schedule editor. */
export interface ModelProvider { id: string; name: string; models: Array<{ id: string; name: string; description?: string; reasoning?: { efforts: ModelEffort[]; defaultEffort?: string } }> }
/** The selectable models and the deployment default, projected for the editor. */
export interface ModelCatalog { default: ModelSelection; providers: ModelProvider[]; failures: Array<{ id: string; name: string; message: string }> }
export interface KanbanSettings { revision: number; worktreeBasePath?: string }
/** Global metadata stored beside the Hub records. */
export interface KanbanMeta { initializedAt?: string; settingsRevision: number; worktreeBasePath?: string }
export interface KanbanState { hubs: HubState[]; settings: KanbanSettings }
/** Legacy single-board state, read only by the migration path. */
/**
 * The board view the interface reads. It is projected from a Hub on every snapshot and
 * never persisted, so it may carry derived fields the stored board does not keep.
 */
export interface BoardState { boardId?: string; effectiveDefaultPreset?: string; localStageIdentities?: Record<string, string>; schemaVersion: 2; revision: number; workflowYaml: string; workflow: Workflow; projects: Project[]; tasks: Task[]; notes: Note[]; /** The bounded Coordination Plan projection this board carries: plans, actual holds, and gate summaries. */ coordination?: CoordinationBoardView; settings?: BoardSettings }
export type BackgroundKind = 'job' | 'schedule';
/** One unsettled activity that outlives the turn, owned by a task conversation. */
export interface BackgroundActivity { kind: BackgroundKind; label: string }
/** The last settled assistant turn of one conversation, identified by its durable event sequence. */
export interface SettledTurn { seq: number; outcome: 'ok' | 'error' }
/** One category of input a conversation still owes the user. */
export type PendingUserWorkKind = 'decision-question' | 'native-question' | 'approval' | 'queued-prompt';
/** Everything a conversation still owes the user before an automatic advance may be admitted. */
export interface PendingUserWork { readonly kinds: readonly PendingUserWorkKind[]; readonly queuedPrompts: number }
export const NO_PENDING_USER_WORK: PendingUserWork = { kinds: [], queuedPrompts: 0 };
/** One conversation's last settled turn, as a card read reports it. */
export interface SettledTurnActivity { sessionId: string; outcome: 'ok' | 'error' }
/** One committed stage-instruction change waiting for the responsible conversation's next request. */
export interface InstructionUpdate {
  /** The exact stage entry the change belongs to; a different entry drops it. */
  entryId: string;
  columnId: string;
  boardId: string;
  /** The Hub revision that committed the change; a later commit replaces the version. */
  version: number;
  /** The current effective instruction, or null when it was removed. */
  instruction: string | null;
}
/**
 * One task's native execution facts, aggregated over its open conversations. The
 * value is derived on read and never stored: `available` says whether the host
 * could be asked, so an unreadable fact is never presented as an idle task.
 */
export interface TaskActivity {
  available: boolean;
  running: boolean;
  pending: PendingUserWorkKind[];
  queuedPrompts: number;
  backgroundCount: number;
  settledTurns: SettledTurnActivity[];
}
/** One conversation's native execution facts as the host owns them. */
export interface ConversationFacts {
  /** At least one owned agent is running: this conversation's own turn or a subagent descendant. */
  running: boolean;
  background: BackgroundActivity[];
  pending: PendingUserWork;
  settledTurn: SettledTurn | null;
}
export const EMPTY_CONVERSATION_FACTS: ConversationFacts = { running: false, background: [], pending: NO_PENDING_USER_WORK, settledTurn: null };
/** How a conversation's failed Session observation is classified. */
export type SessionObservationState = 'unreadable' | 'missing';
/**
 * One conversation the plugin could not observe. It is published beside the
 * conversation facts, never inside them: a failed read is not a fact about the
 * conversation, and nothing that consumes facts may treat it as one.
 */
export interface SessionObservation {
  state: SessionObservationState;
  /** The cause the host reported, preserved for the person rather than reinterpreted. */
  cause: string;
}
/** Where one conversation's durable artifact lives, resolved from storage metadata only. */
export interface SessionArtifactLocation {
  kind: string;
  path: string;
  /** The artifact's opaque change token; a rewrite must refuse when it moved. */
  revision: string;
}
/** One Session's diagnosis after the host re-observed it; a null observation means it was observed. */
export interface SessionInspection {
  observation: SessionObservation | null;
  location?: SessionArtifactLocation;
}
/** The outcome of one successful repair: where the original was kept, and how many identifiers were renamed. */
export interface SessionRepairResult {
  backupPath: string;
  renamed: number;
}
/** One conversation's projected attention, including the client-owned read state. */
export interface Attention { running: boolean; background: BackgroundActivity[]; unread: boolean; awaitingReply: boolean; failed: boolean; pending: PendingUserWork }
/** Transient identity of the entity created by this exact command, never persisted. */
export interface CommandReceipt {
  kind: 'hub' | 'board' | 'project' | 'task' | 'conversation' | 'note' | 'schedule';
  id: string;
  /** How the board's default model fared while a conversation was created; absent when no board named one. */
  model?: ConversationModelOutcome;
  /** How the board's default agent preset fared while a conversation was created; absent when no board named one. */
  preset?: ConversationPresetOutcome;
}
/** One board's publishing state, projected from the stored sharing record. */
export type SharingBoardState = 'in-sync' | 'draft' | 'updates-available' | 'needs-review' | 'update-required' | 'orphan';
export type SharingHubStatus = 'not-published' | 'preview' | 'published' | 'updates-available' | 'needs-review' | 'unavailable';
/** Every team storage the product supports. This tuple is the single declared source of truth. */
export const SHARING_STORAGES = ['git', 'google-drive', 'google-drive-local', 'local-folder'] as const;
export type SharingStorage = (typeof SHARING_STORAGES)[number];
/** The one directory the plugin owns beside the document in a bound team storage location. */
export const TEAM_FILES_DIRECTORY = 'team-files';
/** Deleted team files move here; no tool can list, read, create, edit, or delete inside it. */
export const TEAM_FILES_TRASH_DIRECTORY = '.trash';
export type SharingAuthStatus = 'not-connected' | 'authorizing' | 'connected' | 'error' | 'reconnect-required';
export interface SharingAuthView {
  status: SharingAuthStatus;
  /** Present while the browser sign-in is waiting for the loopback callback. */
  authorizationUrl?: string;
  email?: string;
  error?: Problem;
  drives?: Array<{ id: string; name: string }>;
  folders?: Array<{ id: string; name: string }>;
}
export interface SharingBlockerView { code: string; message: string; boardId?: string; boardName?: string; columnId?: string; tasks?: number }
/** One change a publish would send, or one the team sent, in the product's vocabulary. */
export type SharingChangeSummary =
  | { kind: 'workflow.replaced' }
  | { kind: 'workflow.field-changed'; field: string }
  | { kind: 'workflow.initial-changed'; columnId: string }
  | { kind: 'stage.created'; id: string; name: string }
  | { kind: 'stage.field-changed'; stage: string; field: string }
  | { kind: 'stage.id-changed'; from: string; to: string }
  | { kind: 'stage.removed'; stage: string }
  | { kind: 'stage.layout-set'; stage: string }
  | { kind: 'group.created'; id: string; name: string }
  | { kind: 'group.field-changed'; id: string; field: string }
  | { kind: 'group.removed'; id: string }
  | { kind: 'connection.set'; from: string; to: string }
  | { kind: 'connection.removed'; from: string; to: string }
  | { kind: 'board.created' }
  | { kind: 'board.renamed'; name: string }
  | { kind: 'board.scope-changed'; projects: number; closed: boolean }
  | { kind: 'board.rank-changed' }
  | { kind: 'board.preset-changed'; mode: 'operator' | 'host' | null }
  | { kind: 'board.removed' };
export interface SharingBoardView {
  boardId: string; key?: string; name: string; state: SharingBoardState; bound: boolean;
  /** The local board differs from the version this installation last applied. */
  draft: boolean;
  /** Published events this installation has not applied yet. */
  updates?: number;
  /** What a publish would send, or what the team changed; the texts only for a review. */
  detail?: {
    changes: SharingChangeSummary[];
    local?: string; team?: string; localName?: string; teamName?: string;
  };
}
export interface HubSharingView {
  status: SharingHubStatus;
  provider: SharingStorage;
  providerLabel: string;
  /** Whether this storage serves the Hub's team files, derived from its descriptor. */
  supportsFiles: boolean;
  address: string;
  /** Something the connection reports without failing, such as an abandoned older layout. */
  notice?: { code: string; message: string };
  /** Drive authorization state; absent for storage that needs no account. */
  authorization?: SharingAuthStatus;
  intervalMinutes: number;
  lastCheckedAt?: string;
  lastSyncedAt?: string;
  error?: Problem;
  drafts: number;
  updates: number;
  conflicts: number;
  syncing: boolean;
  boards: SharingBoardView[];
  incoming: Array<{ key: string; name: string }>;
  /** Board removals this installation still owes the team a removal event for. */
  pendingRemovals: Array<{ key: string; name: string }>;
  /** The teams' boards read at connection time, before the user chooses. */
  previewBoards?: Array<{ key: string; name: string }>;
  removed: Array<{ boardId: string; key: string; name: string }>;
  blockers: SharingBlockerView[];
  preview?: { publishedBoards: number; localBoards: number };
}
/** Actions that operate a Hub's team storage. They are not board commands. */
export type SharingCommand =
  | { type: 'sharing.connect'; hubId: string; provider?: SharingStorage; settings?: Record<string, string>; repository?: string; intervalMinutes?: number }
  | { type: 'sharing.receive'; hubId: string }
  | { type: 'sharing.publishInitial'; hubId: string; confirmed: boolean }
  | { type: 'sharing.check'; hubId: string }
  | { type: 'sharing.getUpdates'; hubId: string }
  | { type: 'sharing.updateBoard'; hubId: string; boardId: string }
  | { type: 'sharing.publishBoard'; hubId: string; boardId: string }
  | { type: 'sharing.resolve'; hubId: string; boardId: string; choice: 'local' | 'team' }
  | { type: 'sharing.publishAll'; hubId: string }
  | { type: 'sharing.setInterval'; hubId: string; intervalMinutes: number }
  | { type: 'sharing.disconnect'; hubId: string }
  | { type: 'sharing.restore'; hubId: string; boardId: string }
  | { type: 'sharing.publishOrphan'; hubId: string; boardId: string }
  | { type: 'sharing.auth.start' }
  | { type: 'sharing.auth.cancel' }
  | { type: 'sharing.auth.disconnect' }
  | { type: 'sharing.auth.switch' }
  | { type: 'sharing.drives' }
  | { type: 'sharing.folders'; driveId?: string; parentId?: string }
  | { type: 'sharing.changeLocation'; hubId: string; settings: Record<string, string>; confirmed: boolean };
/** One Google Drive for desktop location discovered on this machine. */
export interface DriveLocationView {
  id: string;
  rootPath: string;
  kind: 'account' | 'legacy';
  status: 'available' | 'unavailable';
  /** Display labels only; the root path is the identity. */
  account?: string;
  driveName?: string;
  reason?: string;
}
/** Why discovery has no locations, when it has none. */
export type DriveDiscoveryState = 'ready' | 'empty' | 'app-missing' | 'unsupported' | 'failed';
export interface DriveDiscoverySourceView {
  id: string;
  ok: boolean;
  reason?: string;
}
export interface DriveDiscoveryView {
  state: DriveDiscoveryState;
  locations: DriveLocationView[];
  /** Every local source consulted, including the ones that failed. */
  sources?: DriveDiscoverySourceView[];
  reason?: Problem;
}
/** One folder in the Drive browser. */
export interface DriveFolderEntry {
  name: string;
  path: string;
  /** Present only when the folder name matches a recognized Drive structure. */
  group?: { id: 'my-drive' | 'shared-drives'; label: string };
}
export interface DriveBrowseView {
  rootId: string;
  path: string;
  parent: string | null;
  entries: DriveFolderEntry[];
  /** Whether the browsed folder already contains the published document. */
  hasDocument: boolean;
  truncated: boolean;
  /** How many folders this page returned. */
  shown: number;
}
export type LocalDriveRequest = { action: 'roots'; refresh?: boolean } | { action: 'list'; path: string };
export type LocalDriveResult =
  | { action: 'roots'; discovery: DriveDiscoveryView }
  | { action: 'list'; page: DriveBrowseView };
/** Why a deletion kept a checkout on disk. */
export type RetainedCheckoutReason = 'folder' | 'unresolved' | 'external';
/** A checkout left on disk because a deletion kept it. */
export interface RetainedCheckout { path: string; projectId: string; taskTitle: string; reason: RetainedCheckoutReason }
/**
 * A deleted task whose attachment bytes could not be removed. The card is gone, so
 * the warning is board-level: it names the task so the person knows which folder to
 * inspect, and the host keeps it transient like the retained-checkout notices.
 */
export interface AttachmentCleanupWarning { taskId: string; taskTitle: string; message: string }
/**
 * Host snapshot: durable state plus per-conversation attention facts and per-Hub publishing.
 * `state` is present on baselines and command responses and omitted from an update frame that
 * did not change the state revision; the client merges it with the state it already holds.
 */
export interface HostSnapshot { scripted?: Record<string, ScriptedSummary>; /** The outcome of the import this response answered, when it answered one. */ workflowImport?: WorkflowImportResult; commandReceipt?: CommandReceipt; state?: KanbanState; stateRevision: number; conversations: Record<string, ConversationFacts>; /** Conversations the plugin could not observe, keyed by Session id; omitted when empty. */ conversationObservations?: Record<string, SessionObservation>; sharing: Record<string, HubSharingView>; sharingAuth?: SharingAuthView; /** Runtime state of every Hub's schedules; omitted when empty. */ scheduleRuntime?: Record<string, HubScheduleRuntime>; /** Transient, in-memory retained checkouts; omitted when empty. */ retainedCheckouts?: RetainedCheckout[]; /** Transient warnings about attachment bytes a deletion could not remove; omitted when empty. */ attachmentCleanupWarnings?: AttachmentCleanupWarning[]; sequence: number }
/** A snapshot that carries the board state: every unary response, baseline, and command result. */
export type FullHostSnapshot = HostSnapshot & { state: KanbanState };
/** A request for one unary snapshot; every field is an optional hint, never a required read. */
export interface SnapshotRequest {
  /** Conversations that must be re-read before the response is built (a rising running status). */
  refreshSessionIds?: string[];
  /** Tasks whose conversations are resolved before historically idle ones (the open drawer). */
  priorityTaskIds?: string[];
  /** Re-read the authorization view instead of using its cached value. */
  refreshAuth?: boolean;
}
/** Client snapshot: host facts plus the client-owned attention projection. State is always merged. */
export interface KanbanSnapshot extends Omit<HostSnapshot, 'conversations' | 'state'> { state: KanbanState; attention: Record<string, Attention>; conversationAttention: Record<string, Attention>; clientEpoch?: number }
export const EMPTY_ATTENTION: Attention = { running: false, background: [], unread: false, awaitingReply: false, failed: false, pending: NO_PENDING_USER_WORK };
export interface ProjectInput { id?: string; name: string; projectPath: string; gitRootPath?: string; defaultBranch?: string; projectKey?: string; /** Absent keeps the stored published key; an empty string clears it. */ publishedKey?: string; /** Absent keeps the stored policy; a new project defaults to Ask. */ worktreePolicy?: WorktreePolicy }
export type Command =
  | { type: 'task.scriptedPlay'; taskId: string }
  /** Start a new execution of the current entry; the only action that captures and runs again. */
  | { type: 'task.scriptedRunAgain'; taskId: string; entryId: string }
  | { type: 'task.scriptedStop'; taskId: string; executionId?: string }
  | { type: 'board.scriptedApprove'; boardId: string; stageId: string; fingerprint: string; stageGeneration: string; taskId?: string }
  /** Cancel the background job named by the current delivery hold. */
  | { type: 'task.scriptedCancelJob'; taskId: string; jobId: string }
  | { type: 'task.scriptedApprove'; taskId: string; executionId: string; fingerprint: string }
  | { type: 'task.scriptedVariable'; taskId: string; projectId: string; stageIdentity: string; name: string; value?: string }
  | { type: 'task.scriptedRetryDelivery'; taskId: string; entryId: string; executionId: string }
  | { type: 'task.scriptedParameters'; taskId: string; entryId: string; values: Record<string, string> }
  | { type: 'hub.create'; name: string }
  | { type: 'hub.rename'; hubId: string; name: string; expectedRevision?: number }
  | { type: 'hub.delete'; hubId: string; confirmed: boolean }
  | { type: 'board.create'; hubId: string; name: string }
  | { type: 'board.rename'; hubId: string; boardId: string; name: string; expectedRevision?: number }
  | { type: 'board.delete'; hubId: string; boardId: string; confirmed: boolean; expectedRevision?: number; sharing?: 'local' | 'team' }
  | { type: 'board.workflow.save'; hubId: string; boardId: string; yaml: string; expectedRevision?: number; presetChoice?: 'host' | 'named' }
  | { type: 'board.stage.update'; hubId: string; boardId: string; stageId: string; patch: StagePatch; expectedRevision?: number }
  /** An absent `projectKeys` allows every project of the Hub; an empty list closes the board to creation. */
  | { type: 'board.projects.save'; hubId: string; boardId: string; projectKeys?: string[]; expectedRevision?: number }
  | { type: 'project.save'; hubId?: string; project: ProjectInput; expectedRevision?: number }
  | { type: 'project.relocate'; hubId?: string; project: ProjectInput & { id: string }; confirmed: boolean; expectedRevision?: number }
  | { type: 'project.relocationRetry'; hubId?: string; projectId: string }
  | { type: 'project.relocationCancel'; hubId?: string; projectId: string }
  | { type: 'project.delete'; hubId?: string; projectId: string; confirmed: boolean; expectedRevision?: number }
  /** Acknowledge a received identity without a project, or restore it; only a published placeholder qualifies. */
  | { type: 'project.dismiss'; hubId?: string; projectId: string; dismissed: boolean; expectedRevision?: number }
  | { type: 'settings.save'; settings: BoardSettings; expectedRevision?: number }
  | ({ type: 'task.create'; hubId?: string; attachmentUploads?: Array<{ name: string; origin: 'upload' | 'clipboard'; data: string }> } & NewTask)
  | { type: 'task.edit'; hubId?: string; taskId: string; title?: string; description?: string; attachmentPaths?: string[]; attachmentUploads?: Array<{ name: string; origin: 'upload' | 'clipboard'; data: string }>; removeAttachmentIds?: string[]; confirmed?: boolean; expectedRevision?: number }
  /** `beforeTaskId` absent places the task at the start of the destination; `null` places it at the end; an id places it before that task. */
  | { type: 'task.move'; hubId?: string; taskId: string; columnId: string; beforeTaskId?: string | null; overrideTransition?: boolean }
  /** Apply a decision stage's chosen option after the person's five-second window closes. */
  | { type: 'task.decide'; hubId?: string; taskId: string; entryId: string; optionId: string; destinationIdentity: string; note?: string }
  | { type: 'task.autoMode'; hubId?: string; taskId: string; enabled: boolean }
  /** Record the pause the agent requested; the task stays put and auto mode stays enabled. */
  | { type: 'task.pause'; hubId?: string; taskId: string; reason: string }
  /** Clear the agent pause and any diagnostic pause, leaving auto mode as it is. */
  | { type: 'task.resume'; hubId?: string; taskId: string }
  /** An omitted `columnId` clears the recording. */
  | { type: 'task.recordTransition'; hubId?: string; taskId: string; columnId?: string; reason?: string; parameters?: Record<string, string> }
  | { type: 'task.runInstruction'; hubId?: string; taskId: string; columnId: string; expectedEnteredAt: number; expectedInstruction: string }
  | { type: 'conversation.create'; hubId?: string; taskId: string; /** A first-start request reuses a conversation created while it was queued. */ ensureFirst?: boolean; /** The entered stage: its owner conversation is created or reopened instead of the main one. */ columnId?: string }
  | { type: 'conversation.close' | 'conversation.reopen'; hubId?: string; taskId: string; sessionId: string }
  /** Attach a branch the task drawer claimed; the source must be a conversation of the task. */
  | { type: 'conversation.attach'; hubId?: string; taskId: string; parentSessionId: string; sessionId: string }
  | { type: 'task.delete'; hubId?: string; taskId: string; confirmed: boolean; expectedWorktreePath: string | null; discardChanges?: boolean; force?: boolean }
  | ({ type: 'worktree.create'; hubId?: string; taskId: string; /** Admit the creation to the repository lane and return before Git runs. */ background?: boolean } & CreateWorktreeInput)
  | { type: 'worktree.attach'; hubId?: string; taskId: string; path: string }
  | { type: 'worktree.dismiss'; hubId?: string; taskId: string }
  | { type: 'worktree.remove'; hubId?: string; taskId: string; confirmed: boolean; expectedWorktreePath: string | null; discardChanges?: boolean; force?: boolean }
  | { type: 'worktree.discardCreate'; hubId?: string; taskId: string; confirmed: boolean }
  | { type: 'operation.retry'; hubId?: string; taskId: string }
  | { type: 'operation.return'; hubId?: string; taskId: string }
  | { type: 'operation.cancel'; hubId?: string; taskId: string }
  | { type: 'operation.dismiss'; hubId?: string; taskId: string }
  | { type: 'retainedCheckout.dismiss'; paths: string[] }
  | { type: 'note.save'; hubId?: string; taskId: string; noteId?: string; content?: string; tags?: string[] }
  | { type: 'note.delete'; hubId?: string; taskId: string; noteId: string }
  | { type: 'schedule.save'; hubId: string; scheduleId?: string; title: string; prompt: string; cron: string; timeZone: string; projectId: string; model?: ModelSelection; newConversation: boolean; archiveWhenIdle: boolean; expectedRevision?: number }
  | { type: 'schedule.delete'; hubId: string; scheduleId: string; confirmed: boolean; expectedRevision?: number }
  | { type: 'schedule.setEnabled'; hubId: string; scheduleId: string; enabled: boolean; expectedRevision?: number }
  | { type: 'schedule.runNow'; hubId: string; scheduleId: string }
  /** Apply a settled archive import; each board and task is applied on its own and the result enumerates them. */
  | { type: 'hub.transfer.import'; hubId: string; uploadId: string; decisions: WorkflowImportDecision[]; projects: TransferProjectDecision[] };
export type Outcome<T> = { ok: true; value: T } | { ok: false; error: Problem };
export interface ClientApi {
  scriptedReview?(request: { boardId: string; stageId: string; taskId?: string }): Promise<ScriptedStageReview>;
  scriptedVariables?(taskId: string): Promise<ScriptedVariablesView>;
  snapshot(request?: SnapshotRequest): Promise<KanbanSnapshot>;
  command(command: Command): Promise<KanbanSnapshot>;
  /** Validate an export selection and report what it would do, without writing anything; absent on older hosts. */
  prepareTransfer?(request: TransferPrepareRequest): Promise<TransferPrepareResult>;
  /** Read what one uploaded archive would do to a Hub without writing anything; absent on older hosts. */
  readTransfer?(request: WorkflowImportReadRequest): Promise<WorkflowImportPlan>;
  /** Delete one uploaded archive the person will not apply. */
  discardTransfer?(request: { uploadId: string }): Promise<void>;
  /** The latest progress of one export or import; null when it is unknown or finished long ago. */
  transferProgress?(request: { id: string }): Promise<TransferProgress | null>;
  sharing(command: SharingCommand): Promise<KanbanSnapshot>;
  localDrive(request: LocalDriveRequest): Promise<LocalDriveResult>;
  branches(taskId: string): Promise<string[]>;
  /** The host model catalog; `refresh` asks the host to rebuild it for a newly opened editor. */
  modelCatalog(refresh?: boolean): Promise<ModelCatalog>;
  /** The MCP servers this host reports, for the board's allowlist control; absent reports none. */
  mcpServers?(): Promise<string[]>;
  /** One task attachment's exact bytes; absent on a host that cannot read them back. */
  readTaskAttachment?(request: { hubId?: string; taskId: string; attachmentId: string }): Promise<{ name: string; bytes: number; origin: string; data: string }>;
  /** Store one draft answer file for a conversation; absent on a host without attachments. */
  saveQuestionAttachment?(request: { sessionId: string; name: string; data: string }): Promise<{ id: string; name: string; bytes: number }>;
  /** Read one draft answer file back so a restored draft can deliver it. */
  readQuestionAttachment?(request: { sessionId: string; id: string }): Promise<{ name: string; data: string }>;
  /** Delete one stored draft answer file whose attachment the user detached. */
  removeQuestionAttachment?(request: { sessionId: string; id: string }): Promise<void>;
  worktreeDefault(taskId: string): Promise<WorktreeDefaults>;
  detectProject(path: string): Promise<ProjectLocation>;
  /** Re-observe one conversation and report its diagnosis with its artifact location; absent on older hosts. */
  sessionInspect?(sessionId: string): Promise<SessionInspection>;
  /** Repair a repeated PTC dispatch identifier in one conversation's artifact; absent on older hosts. */
  sessionRepair?(sessionId: string): Promise<SessionRepairResult>;
  subscribe(listener: (snapshot: KanbanSnapshot) => void): () => void;
}
/** One board an export reports as carrying content the archive cannot transport. */
export interface WorkflowExportAdvisory { boardName: string; reason: 'external-script-source'; detail: string }

/** What one exported board carries: its configuration alone, or the configuration with every task and its data. */
export type TransferLevel = 'config' | 'tasks';
export const TRANSFER_LEVELS: readonly TransferLevel[] = ['config', 'tasks'];
/** One chosen board and the level it is exported at. */
export interface TransferBoardSelection { boardId: string; level: TransferLevel }
/** The heavy data a board exported with tasks may leave out. Task fields, notes, and history always travel. */
export interface TransferCategories { conversations: boolean; attachments: boolean; code: boolean }
export const ALL_TRANSFER_CATEGORIES: TransferCategories = { conversations: true, attachments: true, code: true };
export interface TransferPrepareRequest { hubId?: string; boards: TransferBoardSelection[]; categories: TransferCategories }

/** Why a task blocks an export: the one definition of "active" the gate and the revalidation share. */
export type TransferActiveReason = 'turn' | 'subagent' | 'job' | 'checkout-operation' | 'pending-transition' | 'scripted' | 'first-start' | 'held-message' | 'held-entry';
export interface TransferActiveTask { taskId: string; title: string; boardName: string; reasons: readonly TransferActiveReason[] }
/** A task whose checkout has uncommitted changes; they are not exported. */
export interface TransferDirtyTask { taskId: string; title: string; boardName: string }
/** An approximate size per category, in bytes; the archive may be smaller after compression. */
export interface TransferEstimate { configuration: number; tasks: number; conversations: number; attachments: number; code: number }
/** A Coordination Plan the export leaves out and the board that prevents carrying it. */
export interface TransferOmittedPlan { planId: string; ownerTitle: string; missingBoardName: string }
export interface TransferPreparedBoard { boardId: string; name: string; level: TransferLevel; taskCount: number }
/** Everything the export surface shows before the person confirms; it writes nothing. */
export interface TransferPrepareResult {
  hubId: string;
  boards: readonly TransferPreparedBoard[];
  active: readonly TransferActiveTask[];
  dirty: readonly TransferDirtyTask[];
  estimate: TransferEstimate;
  omittedPlans: readonly TransferOmittedPlan[];
  advisories: readonly WorkflowExportAdvisory[];
  /** The name the browser saves the archive under. */
  fileName: string;
}

/** How one imported entry would land in the destination Hub. */
export type WorkflowImportDestination = 'create' | 'replace' | 'copy' | 'skip' | 'blocked';
/** One card a replacement would strand in a stage the incoming workflow does not define. */
export interface WorkflowImportOrphan { columnId: string; stageIdentity: string; cards: number }
/** One stage a replacement would rename while keeping its cards. */
export interface WorkflowImportRealignment { from: string; to: string; cards: number }
/** One planned entry of an import, as the surface renders it. */
export interface WorkflowImportEntry {
  name: string;
  destination: WorkflowImportDestination;
  targetBoardId: string | null;
  copyName: string | null;
  orphaned: readonly WorkflowImportOrphan[];
  realigned: readonly WorkflowImportRealignment[];
  /** The published identities this entry names that await adoption in the destination Hub. */
  awaitingProjectKeys: readonly string[];
  blockReason: 'invalid-workflow' | 'name-conflict' | 'stale-plan' | null;
  detail: string | null;
  externalScriptSources: readonly string[];
  /** The level the board was exported at. */
  level: TransferLevel;
  /** What the archive brings for this board; all zero for a configuration-only board. */
  taskCount: number;
  conversationCount: number;
  branchCount: number;
}
/** One project the archive's tasks belong to, and what the destination Hub answers for it. */
export interface TransferProjectCandidate {
  /** The project's identity in the archive. */
  key: string;
  name: string;
  taskCount: number;
  scheduleCount: number;
  /** The destination project this identity links to automatically; null when none holds it. */
  match: { projectId: string; name: string } | null;
}
export type TransferProjectDecision =
  | { key: string; action: 'adopt'; path: string }
  | { key: string; action: 'ignore' };
/** What one archive would do to one Hub. */
export interface WorkflowImportPlan {
  hubId: string;
  origin: string;
  /** The upload this plan was read from. */
  uploadId: string;
  entries: readonly WorkflowImportEntry[];
  projects: readonly TransferProjectCandidate[];
  scheduleCount: number;
  planCount: number;
  /** Plans the archive omitted at export, with the board that prevented them. */
  omittedPlans: readonly TransferOmittedPlan[];
}
export interface WorkflowImportReadRequest { hubId?: string; uploadId: string }
/** The settlement one conflicting entry applies with. */
export type WorkflowImportSettlement = 'replace' | 'copy' | 'skip';
export interface WorkflowImportDecision { name: string; settlement: WorkflowImportSettlement; copyName?: string; /** The board the person saw this entry targeting. */ targetBoardId?: string | null }
export interface WorkflowImportApplyRequest { hubId?: string; uploadId: string; decisions: WorkflowImportDecision[]; projects: TransferProjectDecision[] }
/** One board as applying it ended. */
export interface WorkflowImportOutcome { name: string; status: 'created' | 'replaced' | 'skipped' | 'failed'; boardId?: string; reason?: string; code?: string }
/** What happened to one task's branch and checkout. */
export type TransferBranchStatus = 'created' | 'reused' | 'none' | 'kept' | 'failed';
export interface TransferTaskOutcome {
  taskId: string;
  title: string;
  boardName: string;
  status: 'imported' | 'skipped' | 'failed';
  reason?: string;
  code?: string;
  conversations: number;
  branch?: { status: TransferBranchStatus; name?: string; reason?: string };
  /** Whether a worktree was created for the task. */
  worktree: boolean;
}
/** A schedule or a Coordination Plan as applying it ended. */
export interface TransferItemOutcome { id: string; title: string; status: 'imported' | 'skipped' | 'failed'; reason?: string }
/** The result of one applied import. */
export interface WorkflowImportResult {
  hubId: string;
  outcomes: WorkflowImportOutcome[];
  tasks: TransferTaskOutcome[];
  schedules: TransferItemOutcome[];
  plans: TransferItemOutcome[];
  /** Projects registered from a folder the person chose. */
  adoptedProjects: Array<{ key: string; projectId: string; name: string }>;
  /** A cleanup the apply could not finish after its boards landed. */
  cleanupFailure?: Problem;
}
/** Where one long transfer stands; `done` and `total` count entries and are monotonic. */
export interface TransferProgress { phase: 'preparing' | 'reading' | 'writing' | 'applying' | 'finished' | 'failed'; done: number; total: number; message?: string }
export interface QuestionOption { title: string; description: string }
export interface QuestionPage {
  question: string; type: 'exclusive' | 'non_exclusive' | 'freetext'; context?: string;
  options?: QuestionOption[]; weight?: 'critical' | 'medium' | 'easy';
  model_lean?: string; model_lean_reason?: string; answers_affect_followup?: boolean;
}
/**
 * One question page as a round presents it.
 *
 * `questionId` is the page's stable system identity: replacing the page's content keeps the
 * same identity, the same position, and the same draft key. `contentRevision` counts the
 * revisions that changed the wording, type, or available answers; a draft answer records the
 * revision it was entered for, so an invalidated answer is never mistaken for a current one.
 */
/** The page version a structured answer was composed against. */
export interface QuestionPageVersion { questionId: string; contentRevision: number }
export interface RoundPage { callId: string; sequence: number; page: QuestionPage; questionId: string; contentRevision: number }
/** One page an applied revision changed. */
export interface QuestionRevisionPage {
  /** The changed page's stable identity. */
  questionId: string;
  /** Whether the change invalidated the answer the person had already entered on that page. */
  requiresNewAnswer: boolean;
}
/**
 * The round-local state of one revision request.
 *
 * A request keeps the round on its originating page until the agent's turn ends: pending
 * while it runs, failed when that turn returns no valid replacement for the requested page,
 * and updated once the accepted replacements are published together.
 */
export interface QuestionRevisionState {
  status: 'pending' | 'failed' | 'updated';
  /** The request identity the admitted prompt carried. */
  requestId: string;
  /** The page the person asked to revise. */
  questionId: string;
  /**
   * The turn that consumes the request prompt. Absent for a request the host has only
   * persisted and not yet observed in the transcript; the tool then accepts the execution
   * on the projection's own authority.
   */
  responseTurn?: number;
  /** The pages the applied revision changed, in page order; empty until a revision is applied. */
  changed: QuestionRevisionPage[];
}
/**
 * One revision request the host admitted for a conversation but whose ordinary message
 * may not be recorded yet. It bridges the native queue window across reload and restart.
 */
export interface QuestionRevisionAttempt {
  roundId: string;
  questionId: string;
  requestId: string;
  /** False between the durable write and the native admission acknowledgment. */
  admitted: boolean;
  createdAt: string;
}
export interface QuestionRound { id: string; sessionId: string; turnId: string; pages: RoundPage[]; complete: boolean; answered: boolean; revision?: QuestionRevisionState }
export interface QuestionAnswer { choices: string[]; text: string; other: string; notes: string; /**
 * The page content revision this answer was entered for. A missing value belongs to an
 * answer stored before revisions existed, which answers the page's original content.
 */ revision?: number }
/** The slide a draft resumes on: one received question page, or the round's Additional Notes. */
export type QuestionDraftSlide = { kind: 'page'; callId: string } | { kind: 'notes' };
/**
 * One file attached to a question answer. The bytes are a durable attachment of
 * the reply; this record is only what the draft needs to restore and re-deliver
 * it, and it never carries a host path.
 */
export interface QuestionAttachment {
  /** Stable identity within the draft, so one file can be removed by reference. */
  id: string;
  name: string;
  bytes: number;
}
/** The durable subset of one round's form state; transient UI state is never stored. */
export interface QuestionDraftContent {
  /**
   * Monotonic per-round draft version. The host accepts a write only when it is newer
   * than the stored one, so a stale view cannot overwrite a newer answer.
   */
  draftRevision?: number;
  answers: Record<string, QuestionAnswer>;
  generalNotes: string;
  /** Files attached to each question page, keyed by the page callId. */
  pageAttachments?: Record<string, QuestionAttachment[]>;
  /** Files attached to the round as a whole. */
  roundAttachments?: QuestionAttachment[];
  /**
   * Attachment ids in the order the person attached them. Page ownership decides
   * where a file is named in the reply, but this order decides how the files travel,
   * so an answer delivered after a reload keeps the order it was composed in.
   */
  attachmentOrder?: string[];
  active: QuestionDraftSlide | null;
}
/** One conversation's stored draft for a round, with the host timestamp retention uses. */
export interface StoredQuestionDraft extends QuestionDraftContent { updatedAt: string }
/** One conversation-scoped question projection frame; baseline replaces, update supersedes the same session. */
export interface QuestionFeedFrame { kind: 'baseline' | 'update'; rounds: QuestionRound[]; drafts?: Record<string, StoredQuestionDraft> }
