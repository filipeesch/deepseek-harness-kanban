import { z } from 'zod';
import { parseWorkflow } from './workflow.js';
import { BoundedCache } from './bounded-cache.js';
import { canonicalScripted, scriptedDefinitionSchema } from './scripted-definition.js';
import { canonicalDecision, decisionDefinitionSchema, DECISION_LIMITS } from './decision-definition.js';
import { scriptedControlSchema, scriptedHandoffSchema, parameterValuesSchema, taskStageEntrySchema } from './scripted-state.js';
import type { ConnectionLayout, Task, TransitionRule, Workflow } from '../shared/types.js';
import { STAGE_MIN_SIZE, STAGE_SIZE_LIMIT } from './stage-size.js';
import { PROJECT_KEY_PATTERN } from './project-key.js';
import { transitionRule as normalizeTransitionRule } from './transition-rule.js';
import { isAbsolutePath, isDomainId } from './validation.js';
import { AUTO_MODE_PAUSE_REASONS, TASK_ATTACHMENT_ORIGINS, WORKTREE_POLICIES } from '../shared/types.js';
import { COORDINATION_LIMITS, COORDINATION_PLAN_STATES, COORDINATION_RELEASE_OUTCOMES } from '../shared/coordination.js';
import type { CoordinationState } from '../shared/coordination.js';
import { ANCHOR_POINTS_PER_SIDE, CONNECTION_OFFSET_LIMIT } from './connection-anchor.js';
import { taskHistorySchema } from './task-history/entry.js';
import { mcpAllowlistEntry as parseMcpAllowlistEntry } from './mcp-allowlist.js';
import { coordinationHold } from './coordination-hold.js';

/**
 * Shared persisted-schema fragments. The legacy board aggregate and the Hub
 * aggregate validate the same task, workflow, note, and operation shapes; only
 * their cross-record rules differ, so each aggregate composes these parts and
 * keeps its own `superRefine`.
 */

export const id = z.string().refine(isDomainId, 'Expected a safe identifier.');
export const nonempty = z.string().refine(value => value.trim().length > 0, 'Expected nonempty text.');
export const absolutePath = z.string().refine(isAbsolutePath, 'Expected an absolute project or worktree path.');
export const timestamp = z.string().datetime({ offset: true });
export const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
const jsonValue: z.ZodType<JsonValue> = z.lazy(() => z.union([
  z.null(), z.boolean(), z.number().finite(), z.string(), z.array(jsonValue), z.record(z.string(), jsonValue),
]));
export const problem = z.strictObject({ code: nonempty, message: z.string(), details: z.record(z.string(), jsonValue).optional() });
export const createWorktree = z.strictObject({ mode: z.enum(['new', 'existing']), path: absolutePath, branchName: nonempty, sourceBranch: nonempty.optional() });
export const operationRequest = z.discriminatedUnion('kind', [
  createWorktree.extend({ kind: z.literal('create') }),
  z.strictObject({ kind: z.literal('attach'), path: absolutePath }),
  z.strictObject({ kind: z.literal('remove'), discardChanges: z.boolean(), expectedWorktreePath: absolutePath.nullable().optional(), force: z.boolean().optional() }),
  z.strictObject({ kind: z.literal('delete'), discardChanges: z.boolean(), expectedWorktreePath: absolutePath.nullable().optional(), force: z.boolean().optional() }),
  z.strictObject({ kind: z.literal('return') }),
]);
export const operation = z.strictObject({
  id, request: operationRequest,
  phase: z.enum(['queued', 'waiting', 'preflight', 'git', 'switching', 'removing', 'archiving', 'failed']),
  targetPath: absolutePath.optional(), targetDirectory: absolutePath.optional(),
  retainedCheckoutPath: absolutePath.optional(), retainedCheckoutReason: z.enum(['folder', 'unresolved', 'external']).optional(),
  previousDirectories: z.record(id, absolutePath), switchedSessionIds: z.array(id), archivedSessionIds: z.array(id),
  createAttempt: z.strictObject({
    operationId: id, path: absolutePath, gitRootPath: absolutePath, branchName: nonempty, mode: z.enum(['new', 'existing']), absentBefore: z.literal(true),
    sourceCommit: nonempty.optional(),
    reusedBranch: z.boolean().optional(),
    observed: z.strictObject({
      directory: z.enum(['absent', 'empty', 'present']),
      registration: z.enum(['none', 'orphan', 'registered']),
      at: timestamp,
      parentCandidates: z.array(absolutePath),
    }).optional(),
  }).optional(),
  gitCompleted: z.boolean(), error: problem.optional(), createdAt: timestamp,
});

/** One stage as a plan captures it: the authored identifier and its stable board identity. */
export const coordinationStageRef = z.strictObject({ columnId: id, stageIdentity: id });
/** One card-and-stage milestone a gate requires. */
export const coordinationPrerequisite = z.strictObject({ id, taskId: id, stage: coordinationStageRef });
/** One gate: the guarded card, its destination stage, its milestones, and its paragraph. */
const legacyCoordinationGate = z.strictObject({ id, taskId: id, stage: coordinationStageRef, prerequisites: z.array(coordinationPrerequisite), unlockContext: nonempty, updatedAt: timestamp.optional(), /** Tolerated legacy opt-in; dropped on the next write. */ autoStart: z.boolean().optional() });
export const coordinationGate = legacyCoordinationGate.transform(({ autoStart: _autoStart, ...gate }) => gate);
/** One activation frozen at Start: the start message and the parallelism limit. */
export const coordinationActivation = z.strictObject({ id, at: timestamp, message: nonempty, maxParallel: z.number().int().min(COORDINATION_LIMITS.minParallel).max(COORDINATION_LIMITS.maxParallel) });
/** One committed wake record, kept until its delivery is confirmed. */
export const coordinationWake = z.strictObject({ taskId: id, at: timestamp, gateIdsDelivered: z.array(id), stageAtWake: id, confirmed: z.boolean(), deliveredAt: timestamp.optional(), sessionId: id.optional() });
/** One committed Stop halt message, kept until its delivery is confirmed. */
export const coordinationHalt = z.strictObject({ stopId: id, at: timestamp, taskId: id, message: nonempty, confirmed: z.boolean(), deliveredAt: timestamp.optional(), sessionId: id.optional() });
/** The immutable rules of one activated revision. */
const legacyCoordinationPlanSnapshot = z.strictObject({ revision, activatedAt: timestamp, members: z.array(id), gates: z.array(coordinationGate), /** Tolerated legacy limit; dropped on the next write. */ maxInProgress: z.number().int().min(COORDINATION_LIMITS.minParallel).max(COORDINATION_LIMITS.maxParallel).optional(), activation: coordinationActivation.optional(), wakes: z.array(coordinationWake).optional() });
export const coordinationPlanSnapshot = legacyCoordinationPlanSnapshot.transform(({ maxInProgress: _maxInProgress, ...snapshot }) => snapshot);
/** One authored Coordination Plan. */
const legacyCoordinationPlan = z.strictObject({ id, ownerTaskId: id, boardId: id, projectId: id, state: z.enum(COORDINATION_PLAN_STATES), revision, /** Tolerated legacy limit; dropped on the next write. */ maxInProgress: z.number().int().min(COORDINATION_LIMITS.minParallel).max(COORDINATION_LIMITS.maxParallel).optional(), members: z.array(id), gates: z.array(coordinationGate), finished: z.record(id, timestamp).optional(), woken: z.record(id, timestamp).optional(), delivered: z.record(id, z.record(id, z.enum(['wake', 'entry']))).optional(), halts: z.array(coordinationHalt).optional(), lastActive: coordinationPlanSnapshot.optional(), createdAt: timestamp, updatedAt: timestamp });
export const coordinationPlan = legacyCoordinationPlan.transform(({ maxInProgress: _maxInProgress, ...plan }) => plan);
/** One proven stage entry. */
export const coordinationEntry = z.strictObject({ entryId: id, taskId: id, columnId: id, stageIdentity: id, enteredAt: timestamp, at: timestamp });
/** One committed release and its separately readable delivery outcome. */
const legacyCoordinationRelease = z.strictObject({ id, planId: id, gateId: id, planRevision: revision, taskId: id, columnId: id, stageIdentity: id, entryId: id.optional(), requestId: nonempty.optional(), paragraph: nonempty, paragraphDelivered: z.enum(['wake', 'entry', 'earlier']).optional(), outcome: z.enum(COORDINATION_RELEASE_OUTCOMES), /** Tolerated legacy origin; dropped on the next write. */ origin: z.enum(['auto-start']).optional(), at: timestamp, deliveredAt: timestamp.optional(), sessionId: id.optional() });
export const coordinationRelease = legacyCoordinationRelease.transform(({ origin: _origin, ...release }) => release);
/** One retired link kept inertly; its type is free text because older releases wrote it. */
export const legacyCoordinationLink = z.strictObject({ id, type: nonempty, from: id, to: id });
/** The Hub-local coordination aggregate; absent on a Hub stored before the capability existed. */
export const coordinationSchema: z.ZodType<CoordinationState> = z.strictObject({ plans: z.array(coordinationPlan), entries: z.array(coordinationEntry), releases: z.array(coordinationRelease), legacyLinks: z.array(legacyCoordinationLink).optional() });
/** The hold an authorized request carries while its gate is unsatisfied. */
export { coordinationHold } from './coordination-hold.js';

export const pendingTransition = z.strictObject({
  id, fromColumnId: id, columnId: id, mode: z.enum(['move', 'run']), sessionId: id.optional(), text: z.string().optional(), beforeTaskId: id.nullable().optional(),
  worktreeRequest: createWorktree.optional(), transitionOverride: z.boolean().optional(), exceptionUnfinalized: id.optional(), decision: z.strictObject({ optionId: id, note: z.string().min(1).max(DECISION_LIMITS.noteLength).optional(), destinationIdentity: id }).optional(), status: z.enum(['waiting', 'sending', 'failed']), error: problem.optional(),
  origin: z.enum(['auto', 'agent']).optional(), reason: nonempty.optional(), parameters: parameterValuesSchema.optional(), coordination: coordinationHold.optional(), coordinationAutoStart: z.boolean().optional(), sourceEntryId: id.optional(), destinationStageIdentity: id.optional(),
}).superRefine((value, context) => {
  // An agent-declared advance exists to carry its reason to the destination stage
  // and to the manual retry; a record without one would promise a justification it
  // cannot deliver.
  if (value.origin === 'agent' && value.reason === undefined) context.addIssue({ code: 'custom', path: ['reason'], message: 'An agent-declared advance requires the reason it carries.' });
  if (value.exceptionUnfinalized && (value.origin !== 'agent' || value.transitionOverride !== true || value.status !== 'waiting')) context.addIssue({ code: 'custom', path: ['exceptionUnfinalized'], message: 'An unfinalized exception must be a waiting agent override.' });
  // A decision choice is the person's route, not a host advance: it carries its own payload.
  if (value.decision !== undefined && value.origin !== undefined) context.addIssue({ code: 'custom', path: ['decision'], message: 'A decision route does not carry an advance origin.' });
}).transform(({ coordinationAutoStart: _coordinationAutoStart, ...transition }) => transition);
export const autoModePause = z.strictObject({
  reason: z.enum(AUTO_MODE_PAUSE_REASONS),
  at: timestamp,
  message: z.string().optional(),
});
/** The pause the agent requested; it exists only while auto mode stays enabled. */
export const autoModeHold = z.strictObject({ reason: nonempty, at: timestamp });
export const autoMode = z.strictObject({ enabled: z.boolean(), pause: autoModePause.optional(), hold: autoModeHold.optional() }).superRefine((value, context) => {
  if (value.hold !== undefined && !value.enabled) context.addIssue({ code: 'custom', path: ['hold'], message: 'A pause requires auto mode to be enabled.' });
});
/** An authored stage position; the workflow parser owns the accepted range. */
export const stagePosition = z.strictObject({ x: z.number().finite(), y: z.number().finite() });
/** One authored transition entry; the bare identifier form is normalized on read. */
export const transitionRule = z.union([
  id,
  z.strictObject({ to: id, when: nonempty.optional() }),
]).transform((value): TransitionRule => typeof value === 'string'
  ? normalizeTransitionRule(value)
  : normalizeTransitionRule(value.to, value.when));
/** An authored stage size; the workflow parser owns the accepted minimum and range. */
export const stageSize = z.strictObject({
  width: z.number().finite().min(STAGE_MIN_SIZE.width).max(STAGE_SIZE_LIMIT),
  height: z.number().finite().min(STAGE_MIN_SIZE.height).max(STAGE_SIZE_LIMIT),
});
/** One authored touch point on a stage boundary. */
export const connectionAnchor = z.strictObject({
  side: z.enum(['top', 'right', 'bottom', 'left']),
  at: z.number().int().min(0).max(ANCHOR_POINTS_PER_SIDE - 1),
});
/** One authored displacement of an adjustable connection segment. */
export const connectionSegment = z.strictObject({
  axis: z.enum(['x', 'y']),
  offset: z.number().finite().min(-CONNECTION_OFFSET_LIMIT).max(CONNECTION_OFFSET_LIMIT),
});
/** One authored connection layout; the workflow parser owns the pair rule. */
export const connectionLayout = z.strictObject({
  from: id, to: id, source: connectionAnchor.optional(), target: connectionAnchor.optional(), segments: z.array(connectionSegment).optional(),
});
export const column = z.strictObject({
  id, key: id.optional(), name: nonempty, description: nonempty.optional(), agent: id.optional(), scripted: scriptedDefinitionSchema.optional(), decision: decisionDefinitionSchema.optional(), onEnterPrompt: z.string().optional(), allowedTransitions: z.array(transitionRule).optional(), position: stagePosition.optional(), size: stageSize.optional(),
});
export const group = z.strictObject({ id, name: nonempty, columnIds: z.array(id).min(1) });
/** One model route: a provider, the provider-owned model, and an optional adapter-owned effort. */
export const modelSelection = z.strictObject({ provider: nonempty, model: nonempty, reasoningEffort: nonempty.optional() });
/** One authored MCP allowlist entry: a server, or one `server/tool` pair. */
export const mcpAllowlistEntry = z.string().refine(value => parseMcpAllowlistEntry(value) !== undefined, 'Expected a server or server/tool entry.');
/** One agent a board declares; `main` is always resolvable even when the document omits it. */
export const workflowAgent = z.strictObject({
  id, name: nonempty, preset: nonempty.optional(), model: modelSelection.optional(),
});
export const workflow = z.strictObject({
  name: nonempty, description: nonempty.optional(), initialColumnId: id, defaultView: z.enum(['board', 'workflow']).optional(), columns: z.array(column).min(1), groups: z.array(group),
  model: modelSelection.optional(),
  agentPreset: nonempty.optional(),
  agents: z.array(workflowAgent).optional(),
  mcp: z.array(mcpAllowlistEntry).optional(),
  connections: z.array(connectionLayout).optional(),
}).superRefine((value, context) => {
  const ids = new Set(value.columns.map(column => column.id));
  const agentIds = new Set(['main', ...(value.agents ?? []).map(agent => agent.id)]);
  if (new Set((value.agents ?? []).map(agent => agent.id)).size !== (value.agents ?? []).length) {
    context.addIssue({ code: 'custom', path: ['agents'], message: 'Agent IDs must be unique.' });
  }
  value.columns.forEach((column, index) => {
    if (column.agent !== undefined && !agentIds.has(column.agent)) context.addIssue({ code: 'custom', path: ['columns', index, 'agent'], message: 'A stage agent must name a declared agent.' });
    if (column.scripted === undefined) {
      if (column.decision !== undefined && column.agent !== undefined) context.addIssue({ code: 'custom', path: ['columns', index, 'agent'], message: 'A decision stage cannot name an agent.' });
      return;
    }
    if (column.agent !== undefined) context.addIssue({ code: 'custom', path: ['columns', index, 'agent'], message: 'A scripted stage cannot name an agent.' });
    if (column.onEnterPrompt?.trim() || column.allowedTransitions !== undefined) context.addIssue({code: 'custom', path: ['columns', index, 'scripted'], message: 'Scripted execution cannot be combined with prompt or allowed transitions.'});
    for (const target of Object.values(column.scripted.exits)) if (target === column.id || !ids.has(target)) context.addIssue({code: 'custom', path: ['columns', index, 'scripted', 'exits'], message: 'A scripted target must name another existing stage.'});
  });
});
export const note = z.strictObject({
  id, taskId: id, content: nonempty, createdAt: timestamp, updatedAt: timestamp, tags: z.array(nonempty).optional(),
});
/** The retired card link as it is still stored: only the inert migration reads this shape. */
export const legacyHubRelation = z.strictObject({ id, type: z.enum(['epic', 'related']), from: id, to: id });
const relocationLocationShape = { projectPath: absolutePath, gitRootPath: absolutePath.optional(), defaultBranch: nonempty.optional() };
const relocationFrom = z.strictObject(relocationLocationShape).superRefine((value, context) => {
  if (value.defaultBranch !== undefined && value.gitRootPath === undefined) context.addIssue({ code: 'custom', path: ['defaultBranch'], message: 'A default branch requires a Git root.' });
});
const relocationTo = z.strictObject({ name: nonempty, ...relocationLocationShape }).superRefine((value, context) => {
  if (value.defaultBranch !== undefined && value.gitRootPath === undefined) context.addIssue({ code: 'custom', path: ['defaultBranch'], message: 'A default branch requires a Git root.' });
});
/** The durable project relocation journal; absent on a project with no recorded relocation. */
export const projectRelocation = z.strictObject({
  id,
  request: z.strictObject({ from: relocationFrom, to: relocationTo }),
  phase: z.enum(['queued', 'preflight', 'waiting', 'migrating', 'worktrees', 'sessions', 'workspace', 'failed']),
  error: problem.optional(),
  migratedSessionIds: z.array(id),
  started: z.boolean(),
  createdAt: timestamp,
});
/** A stable project key: lowercase, hyphen-separated, bounded. */
export const projectKey = z.string().refine(value => PROJECT_KEY_PATTERN.test(value), 'Expected a safe project key.');
/**
 * The project fields both record shapes share. A project is either registered with a
 * directory, or a placeholder that exists only because a received board names its key.
 * A placeholder never carries a path, a Git root, or a default branch, so no
 * path-dependent operation can read a fake directory.
 */
const projectFields = {
  id, name: nonempty,
  projectPath: absolutePath.optional(),
  gitRootPath: absolutePath.optional(), defaultBranch: nonempty.optional(), workspaceId: id.optional(), workspaceOwned: z.boolean().optional(), worktreePolicy: z.enum(WORKTREE_POLICIES).optional(), operation: projectRelocation.optional(),
  /**
   * The key this Hub's boards name the project by; absent means its local key. A placeholder
   * carries one only when its local key had to be mechanical, because another project already
   * holds the identity as its local key.
   */
  publishedKey: projectKey.optional(),
  /** Present only on a placeholder created from a received document. */
  origin: z.literal('published').optional(),
  /** Present only on a published placeholder this installation acknowledged without a project. */
  dismissed: z.boolean().optional(),
};
function projectIssues(value: { origin?: 'published'; projectPath?: string; gitRootPath?: string; defaultBranch?: string; workspaceId?: string; workspaceOwned?: boolean; operation?: unknown; publishedKey?: string; dismissed?: boolean }, context: z.RefinementCtx): void {
  const issue = (path: string, message: string): void => { context.addIssue({ code: 'custom', path: [path], message }); };
  if (value.origin === 'published') {
    if (value.projectPath !== undefined) issue('projectPath', 'A published placeholder has no project path.');
    if (value.gitRootPath !== undefined) issue('gitRootPath', 'A published placeholder is not Git-backed.');
    if (value.defaultBranch !== undefined) issue('defaultBranch', 'A published placeholder has no default branch.');
    if (value.workspaceId !== undefined || value.workspaceOwned !== undefined) issue('workspaceId', 'A published placeholder has no native workspace.');
    if (value.operation !== undefined) issue('operation', 'A published placeholder has no relocation.');
    return;
  }
  if (value.projectPath === undefined) issue('projectPath', 'A project requires a project path.');
  if (value.defaultBranch !== undefined && value.gitRootPath === undefined) issue('defaultBranch', 'A default branch requires a Git root.');
  if (value.dismissed !== undefined) issue('dismissed', 'Only a published placeholder can be ignored.');
}
/** A stored project whose key may still be missing until the open backfill assigns one. */
export const storedProject = z.strictObject({ ...projectFields, projectKey: projectKey.optional() }).superRefine(projectIssues);
/** A project in an opened Hub: it always carries its key. */
export const project = z.strictObject({ ...projectFields, projectKey }).superRefine(projectIssues);


/**
 * One task attachment: its sanitized display name, its exact byte length, and the
 * source it was added from. The bytes are plugin-owned and never persisted here.
 */
export const taskAttachment = z.strictObject({
  id, name: nonempty, bytes: z.number().int().nonnegative(), origin: z.enum(TASK_ATTACHMENT_ORIGINS),
});

/** The task fields both aggregates persist; the Hub aggregate adds `boardId`. */
export const baseTask = z.strictObject({
  attachments: z.array(taskAttachment).optional(),
  stageEntry: taskStageEntrySchema.optional(), scripted: scriptedControlSchema.optional(), scriptedHandoff: scriptedHandoffSchema.optional(),
  id, projectId: id, title: nonempty, description: z.string(), columnId: id, position: z.number().finite(),
  sessionIds: z.array(id), closedSessionIds: z.array(id), effectiveCwd: absolutePath,
  sessionRoles: z.record(id, z.strictObject({ agent: id, modelFallback: z.strictObject({ requested: modelSelection, inUse: modelSelection.optional() }).optional() })).optional(),
  heldMessages: z.array(z.strictObject({ id, fromSessionId: id, agent: id.optional(), columnId: id, body: z.string(), at: timestamp })).optional(),
  releasedMessages: z.array(id).optional(),
  worktree: z.strictObject({ path: absolutePath, branch: nonempty, owned: z.boolean(), status: z.enum(['preparing', 'ready', 'error']), error: problem.optional() }).nullable(),
  worktreeDismissed: z.boolean().optional(),
  unclaimedWorktrees: z.array(z.strictObject({ path: absolutePath, branch: nonempty, error: problem })).optional(),
  worktreeWorkspaceId: id.optional(), worktreeWorkspaceOwned: z.boolean().optional(),
  operation: operation.nullable(), pendingTransition: pendingTransition.optional(),
  instructionPending: z.strictObject({ columnId: id, enteredAt: z.number().finite(), hold: z.strictObject({ code: z.literal('agent-preset-unavailable'), agent: id, preset: nonempty.optional() }).optional() }).optional(),
  instructionUpdate: z.strictObject({ entryId: id, columnId: id, boardId: id, version: revision, instruction: z.string().nullable() }).optional(),
  firstStart: z.strictObject({ columnId: id, enteredAt: z.number().finite(), instruction: nonempty, deliveryId: id, status: z.enum(['pending', 'dispatched', 'failed']), sessionId: id.optional(), error: problem.optional(), at: timestamp }).optional(),
  heldEntry: z.strictObject({ entryId: id, columnId: id, hold: coordinationHold, mode: z.enum(['run', 'move', 'resume']), since: timestamp, cause: z.literal('milestone').optional(), text: nonempty.optional(), requestId: nonempty.optional(), reason: nonempty.optional(), fromColumnId: id.optional() }).optional(),
  deferredFirstStart: z.strictObject({ planId: id, mode: z.enum(['agent', 'scripted']).optional(), columnId: id, enteredAt: z.number().finite(), instruction: nonempty.optional(), deliveryId: id, status: z.enum(['held', 'released', 'started', 'failed']), sessionId: id.optional(), error: problem.optional(), at: timestamp }).optional(),
  autoMode: autoMode.optional(),
  recordedTransition: z.strictObject({ fromColumnId: id, columnId: id, at: timestamp, reason: nonempty.optional(), parameters: parameterValuesSchema.optional(), exception: z.strictObject({ id, sessionId: id, turn: z.number().int().nonnegative(), entryId: id }).optional() }).optional(), history: taskHistorySchema.optional(), createdAt: timestamp, updatedAt: timestamp,
});

/** The task fields the shared invariant check reads. */
export type TaskCheckValue = Pick<Task, 'projectId' | 'columnId' | 'sessionIds' | 'closedSessionIds' | 'operation' | 'pendingTransition' | 'instructionPending' | 'recordedTransition' | 'firstStart'> & Partial<Pick<Task, 'sessionRoles'>>;

/** The authored connection layouts in a stable order, so identity does not depend on edit order. */
function sortedConnections(value: readonly ConnectionLayout[] | undefined): ConnectionLayout[] {
  if (value === undefined) return [];
  return [...value].sort((left, right) => left.from.localeCompare(right.from) || left.to.localeCompare(right.to));
}

function shapeConnection(value: ConnectionLayout): Record<string, unknown> {
  return {
    from: value.from,
    to: value.to,
    source: value.source,
    target: value.target,
    segments: value.segments?.map(segment => ({ axis: segment.axis, offset: segment.offset })),
  };
}

function workflowShape(value: Workflow, includeLayout: boolean, includeIdentity = true): string {
  return JSON.stringify({
    name: value.name,
    description: value.description,
    defaultView: value.defaultView,
    initialColumnId: value.initialColumnId,
    columns: value.columns.map(item => ({
      id: item.id, ...(includeIdentity ? { key: item.key } : {}), name: item.name, description: item.description, agent: item.agent, onEnterPrompt: item.onEnterPrompt,
      scripted: canonicalScripted(item.scripted),
      decision: canonicalDecision(item.decision),
      allowedTransitions: item.allowedTransitions?.map(rule => normalizeTransitionRule(rule.to, rule.when)),
      ...(includeLayout ? { position: item.position, size: item.size } : {}),
    })),
    groups: value.groups.map(item => ({ id: item.id, name: item.name, columnIds: item.columnIds })),
    model: value.model === undefined ? undefined : { provider: value.model.provider, model: value.model.model, reasoningEffort: value.model.reasoningEffort },
    agentPreset: value.agentPreset,
    agents: value.agents === undefined ? undefined : value.agents.map(agent => ({
      id: agent.id, name: agent.name, preset: agent.preset,
      model: agent.model === undefined ? undefined : { provider: agent.model.provider, model: agent.model.model, reasoningEffort: agent.model.reasoningEffort },
    })),
    mcp: value.mcp === undefined ? undefined : [...value.mcp],
    ...(includeLayout ? { connections: sortedConnections(value.connections).map(shapeConnection) } : {}),
  });
}

/**
 * What a Hub parse needs from one workflow document, derived once per distinct text: the
 * canonical form of the parsed workflow and each stage's authored description, or the
 * message of the parse error. Only immutable derived values are kept, never the parsed
 * workflow object, so no caller can alter what another one reads.
 */
export type WorkflowParseFacts =
  | { readonly ok: true; readonly canonical: string; readonly descriptions: ReadonlyMap<string, string | undefined> }
  | { readonly ok: false; readonly message: string };

const PARSE_FACTS_ENTRIES = 64;
/** Characters of workflow text the remembered documents may hold together (about 8 MB of text). */
const PARSE_FACTS_TEXT = 4_000_000;
const parseFactsCache = new BoundedCache<string, WorkflowParseFacts>(PARSE_FACTS_ENTRIES, PARSE_FACTS_TEXT);

/** Parse a workflow document at most once while its text stays remembered. */
export function workflowParseFacts(yaml: string): WorkflowParseFacts {
  const known = parseFactsCache.get(yaml);
  if (known !== undefined) return known;
  let facts: WorkflowParseFacts;
  try {
    const parsed = parseWorkflow(yaml);
    facts = { ok: true, canonical: canonicalWorkflow(parsed), descriptions: new Map(parsed.columns.map(column => [column.id, column.description])) };
  } catch (error) {
    facts = { ok: false, message: error instanceof Error ? error.message : 'Invalid workflow YAML.' };
  }
  parseFactsCache.set(yaml, facts, yaml.length);
  return facts;
}

/** Test seam: forget every remembered document. */
export function clearWorkflowParseFacts(): void { parseFactsCache.clear(); }

/** Recover stage descriptions omitted by older persisted projections, without changing YAML. */
export function restoreLegacyStageDescriptions(value: Workflow, yaml: string): Workflow {
  const facts = workflowParseFacts(yaml);
  if (!facts.ok) return value;
  const descriptions = facts.descriptions;
  let changed = false;
  const columns = value.columns.map(column => {
    const description = descriptions.get(column.id);
    if (column.description !== undefined || description === undefined) return column;
    changed = true;
    return { ...column, description };
  });
  return changed ? { ...value, columns } : value;
}

/** The persisted workflow identity, including its diagram layout. */
export function canonicalWorkflow(value: Workflow): string {
  return workflowShape(value, true);
}

/**
 * What a workflow publishes: its meaning and its diagram layout, never its stage
 * identity. Two documents that differ only in the authored `key` lines are the same
 * board to a publish, so sharing compares them through this.
 */
export function workflowContent(value: Workflow): string {
  return workflowShape(value, true, false);
}

/**
 * The workflow without its diagram layout: the flow two versions must share to merge.
 * The stable identity is excluded: it says which stage is which, not what the stage
 * means, so a board that gained identities is still comparable to one that has none.
 */
export function workflowMeaning(value: Workflow): string {
  return workflowShape(value, false, false);
}

type Issue = (path: (string | number)[], message: string) => void;

/**
 * One shared per-task invariant pass. Both aggregates record issues at the same
 * `tasks.<index>.<field>` paths; the caller supplies the column set that applies
 * to each task, because a Hub resolves them per board.
 */
export function createTaskInvariantChecker(projectIds: ReadonlySet<string>, issue: Issue) {
  const sessionOwners = new Set<string>();
  const operationIds = new Set<string>();
  const transitionIds = new Set<string>();
  const unique = (values: string[], path: (string | number)[]): void => {
    if (new Set(values).size !== values.length) issue(path, 'Identifiers must be unique.');
  };
  return {
    check(value: TaskCheckValue, index: number, columnIds: ReadonlySet<string>, columnMessage = 'Task column does not exist.'): void {
      if (!projectIds.has(value.projectId)) issue(['tasks', index, 'projectId'], 'Task project does not exist.');
      if (!columnIds.has(value.columnId)) issue(['tasks', index, 'columnId'], columnMessage);
      unique(value.sessionIds, ['tasks', index, 'sessionIds']);
      unique(value.closedSessionIds, ['tasks', index, 'closedSessionIds']);
      const sessions = new Set(value.sessionIds);
      for (const sessionId of Object.keys(value.sessionRoles ?? {})) {
        if (!sessions.has(sessionId)) issue(['tasks', index, 'sessionRoles'], 'A conversation role must name a conversation of the task.');
      }
      for (const sessionId of value.sessionIds) {
        if (sessionOwners.has(sessionId)) issue(['tasks', index, 'sessionIds'], 'A native session cannot belong to multiple tasks.');
        sessionOwners.add(sessionId);
      }
      for (const sessionId of value.closedSessionIds) {
        if (!sessions.has(sessionId)) issue(['tasks', index, 'closedSessionIds'], 'Closed sessions must belong to the task.');
      }
      if (value.instructionPending && !columnIds.has(value.instructionPending.columnId)) issue(['tasks', index, 'instructionPending', 'columnId'], 'Instruction entry column does not exist.');
      // A recorded transition is routing intent, not a reference the workflow must
      // still satisfy: a workflow edit may remove its target, and that is exactly
      // the stale recording the advance must report instead of refusing the edit.
      if (value.recordedTransition && !columnIds.has(value.recordedTransition.fromColumnId)) {
        issue(['tasks', index, 'recordedTransition', 'fromColumnId'], 'Recorded transition source column does not exist.');
      }
      if (value.pendingTransition) {
        const pending = value.pendingTransition;
        if (transitionIds.has(pending.id)) issue(['tasks', index, 'pendingTransition', 'id'], 'Pending transition IDs must be unique.');
        transitionIds.add(pending.id);
        for (const key of ['fromColumnId', 'columnId'] as const) {
          if (!columnIds.has(pending[key])) issue(['tasks', index, 'pendingTransition', key], 'Pending transition column does not exist.');
        }
        if (pending.sessionId !== undefined && !sessions.has(pending.sessionId)) issue(['tasks', index, 'pendingTransition', 'sessionId'], 'Pending transition session must belong to the task.');
      }
      if (value.operation) {
        if (operationIds.has(value.operation.id)) issue(['tasks', index, 'operation', 'id'], 'Operation IDs must be unique.');
        operationIds.add(value.operation.id);
        for (const key of ['switchedSessionIds', 'archivedSessionIds'] as const) {
          unique(value.operation[key], ['tasks', index, 'operation', key]);
          for (const sessionId of value.operation[key]) {
            if (!sessions.has(sessionId)) issue(['tasks', index, 'operation', key], 'Operation sessions must belong to the task.');
          }
        }
        for (const sessionId of Object.keys(value.operation.previousDirectories)) {
          if (!sessions.has(sessionId)) issue(['tasks', index, 'operation', 'previousDirectories'], 'Operation directory entries must belong to the task.');
        }
      }
    },
  };
}