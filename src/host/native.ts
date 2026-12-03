import type { Context } from '@deepseek-ai/cordis';
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller';
import type {} from '@deepseek-ai/dsh-agent';
import type {} from '@deepseek-ai/dsh-working-directory';
import type {} from '@deepseek-ai/dsh-workspace';
import type {} from '@deepseek-ai/dsh-sandbox-policy';
import { Session, SessionId } from '@deepseek-ai/dsh-session';
import { writableRoots, type SandboxExecutionPolicy, type ConfinedArgv } from '@deepseek-ai/dsh-sandbox';
import { randomUUID } from 'node:crypto';
import { lstat, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { GitAccess, GitDeadline, GitExecutor, SessionPort, CommandResult, ProjectProbe, WorkspacePort, HumanPromptContent } from '../shared/ports.js';
import type { GitProject } from '../shared/types.js';
import { KanbanError, invariant } from '../shared/errors.js';
import { createNativeSessionFacts, inspectedOpenTurn, nativePendingKinds } from './native-facts.js';
import { scanRelatedSessions, type TopologySession } from './session-topology.js';
import type { ConversationBlocker, ConversationIdleReport } from '../shared/conversation-idle.js';
import { optionalService } from './scripted/native-policy.js';
import type { ConversationFactsReader } from './conversation-facts.js';
import { createSessionHistory, type SessionHistory, type SessionHistoryReader } from './session-history.js';
import { createQueuedPromptReader, PluginPromptLedger, promptIdentity, stageInstructionQueued } from './queued-prompts.js';
import { createStageDelivery } from './stage-delivery.js';
import { createStageInstructionMessage, STAGE_INSTRUCTION_SOURCE_KIND } from './stage-message.js';
import { executeCommand } from './host-command.js';
import { FILTER_CONFIG_ARGS, parseScopedConfig, worktreeHardening } from './git-hardening.js';
import { createHostProjectProbe } from './project-probe.js';

const EXECUTION_TIMEOUT_MS = 60_000;
const READ_TIMEOUT_MS = 30_000;
/**
 * A command that touches a checkout's working tree costs what the repository costs,
 * so it gets its own ceiling instead of the ref-read deadline. The numbers were
 * calibrated against a 147k-file checkout writing at about 4.6 MB/s.
 */
const GIT_DEADLINE_MS: Record<GitDeadline, number> = { read: EXECUTION_TIMEOUT_MS, tree: 5 * 60_000, write: 15 * 60_000 };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function inside(root: string, path: string): boolean {
  const part = relative(root, path);
  return part === '' || (!isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep));
}
function absolute(path: string): void {
  invariant(isAbsolute(path) && !path.includes('\0'), 'INVALID_PATH', 'An absolute execution-world path is required.');
}
/** Resolve existing ancestors too: a not-yet-created worktree must not escape through a symlink. */
async function canonicalTarget(path: string): Promise<string> {
  absolute(path);
  try { return await realpath(path); }
  catch (error) {
    if (!record(error) || error.code !== 'ENOENT') throw error;
    const entry = await lstat(path).catch((failure: unknown) => {
      if (record(failure) && failure.code === 'ENOENT') return undefined;
      throw failure;
    });
    invariant(!entry?.isSymbolicLink(), 'INVALID_PATH', 'A dangling symlink is not a safe operation target.');
    const parent = dirname(path);
    invariant(parent !== path, 'INVALID_PATH', 'The operation path has no accessible filesystem root.');
    return join(await canonicalTarget(parent), basename(path));
  }
}
async function directoryPath(path: string): Promise<string> {
  absolute(path);
  const result = await realpath(path);
  invariant((await stat(result)).isDirectory(), 'INVALID_DIRECTORY', 'The selected path is not an existing directory.');
  return result;
}
function inspectedDirectory(history: SessionHistory): string | undefined {
  let current = history.header.cwd;
  for (const event of history.events) {
    if (event.type === 'working-directory/change') current = event.data.cwd;
  }
  return current;
}
function validatePolicy(policy: SandboxExecutionPolicy): SandboxExecutionPolicy {
  invariant(['read-only', 'workspace-write', 'danger-full-access'].includes(policy.mode),
    'SANDBOX_POLICY_UNAVAILABLE', 'The native sandbox returned an unsupported policy.');
  absolute(policy.workspaceRoot);
  return policy;
}
/** Select a REAL policy which is no broader than any participant; never manufacture a shared root. */
function commonPolicy(policies: SandboxExecutionPolicy[]): SandboxExecutionPolicy {
  const confined = policies.filter((policy) => policy.mode !== 'danger-full-access');
  if (confined.length === 0) return policies[0]!;
  const readOnly = confined.find((policy) => policy.mode === 'read-only');
  if (readOnly) return readOnly;
  const selected = confined.find((candidate) => writableRoots(candidate).every((root) =>
    confined.every((other) => writableRoots(other).some((grant) => inside(grant, root)))));
  invariant(selected, 'SANDBOX_POLICY_CONFLICT',
    'These conversations have incompatible sandbox roots; no existing policy safely confines a shared Git operation.');
  return selected;
}

/** The listed session metadata one ownership scan reads, as the gateway reports it. */
type ListedSession = { sessionId: unknown; cwd?: string; parentSessionId?: unknown; origin?: 'subagent'; projections?: { values?: { workingDirectory?: unknown } } };

/** The minimal public job-registry face Kanban needs; absent leaves job cancellation unavailable. */
interface JobControlPort { kill(id: string, caller: string, reason?: string): 'requested' | 'already-finished' }

/** Optional Host integrations the native adapters read; absent creates the public history reader. */
export interface NativePortsOptions {
  conversationFacts?: ConversationFactsReader;
  history?: SessionHistoryReader;
}

/** Native adapters own no session history, permission grants, or replacement runtime. */
export function createNativePorts(ctx: Context, options: NativePortsOptions = {}): { sessions: SessionPort; executor: GitExecutor; workspaces: WorkspacePort; probe: ProjectProbe } {
  const history = options.history ?? createSessionHistory(ctx);
  const projections = (id: string, signal = AbortSignal.timeout(READ_TIMEOUT_MS)) =>
    ctx.sessionController.projections({ sessionId: SessionId(id) }, signal);
  const activity = (id: string) => ctx.waterfall('workspace/session-activity',
    { sessionId: SessionId(id) }, () => Promise.resolve([]));
  /**
   * The single readiness computation behind isIdle and idleReport: the activity families
   * first (a conversation that already owns work needs no projection read), then the live
   * agent, then the exact projections, then the committed log.
   */
  const idleReport = async (id: string): Promise<ConversationIdleReport> => {
    const blockers: ConversationBlocker[] = [];
    for (const entry of await activity(id)) {
      if (entry.kind === 'turn' || entry.kind === 'subagent') { blockers.push({ family: entry.kind }); continue; }
      if (entry.kind !== 'job' && entry.kind !== 'schedule') continue;
      const items = Array.isArray(entry.items) ? entry.items : [];
      if (items.length === 0) { blockers.push({ family: entry.kind, label: entry.kind }); continue; }
      for (const item of items) {
        const value = item as { id?: unknown; label?: unknown } | undefined;
        blockers.push({ family: entry.kind,
          ...(typeof value?.id === 'string' ? { id: value.id } : {}),
          label: typeof value?.label === 'string' && value.label.trim() ? value.label.trim() : typeof value?.id === 'string' ? value.id : entry.kind });
      }
    }
    if (blockers.length === 0) {
      const agent = ctx.agents.get(SessionId(id));
      // nextStep can contain non-waking native cwd/context notices; those are not active work.
      if (agent && agent.status !== 'idle') blockers.push({ family: 'turn' });
      if (agent && agent.inbox.nextTurn.length > 0) blockers.push({ family: 'inbox' });
    }
    if (blockers.length === 0) {
      const projection = await projections(id);
      if (projection?.kind !== 'sequenced') throw new KanbanError('SESSION_STATE_UNAVAILABLE', 'Exact native activity projections are unavailable.');
      const boundary: unknown = projection.values['turnBoundary'];
      if (record(boundary) && boundary.openTurnStartSeq != null) blockers.push({ family: 'turn' });
      const inbox: unknown = projection.values.inbox;
      if (record(inbox) && Array.isArray(inbox['next-turn']) && inbox['next-turn'].length > 0) blockers.push({ family: 'inbox' });
      if (blockers.length === 0) {
        const snapshot = await history.read(id);
        if (inspectedOpenTurn(snapshot)) blockers.push({ family: 'turn' });
        for (const kind of nativePendingKinds(projection, snapshot)) blockers.push({ family: kind === 'native-question' ? 'question' : 'approval' });
      }
    }
    return { idle: blockers.length === 0, blockers };
  };
  const resolveAgent = async (id: string) => {
    const resolved = await ctx.sessionController.resolveAgent(SessionId(id));
    if ('error' in resolved) throw resolved.error;
    return resolved.agent;
  };
  const policiesFor = async (project: GitProject, ids: string[], signal?: AbortSignal, access: GitAccess = 'read'): Promise<SandboxExecutionPolicy[]> => {
    const policyService = ctx.get('sandboxPolicy');
    invariant(policyService, 'SANDBOX_POLICY_UNAVAILABLE', 'The native sandbox policy service is unavailable.');
    if (ids.length === 0 || access === 'worktree') {
      // A lazy task or a Hub transfer can have no native session, so there is no session policy
      // to inherit: its reads run under the default policy rooted at the project's Git root, and
      // its writes, plugin-built host actions, run with full access. A worktree add, remove, or repair runs unconfined for every task: its target usually
      // lives outside every conversation's workspace, and a Windows process sandbox grants
      // writes to the workspace root only. The plugin canonicalizes its paths, proves
      // repository ownership, and runs it with repository-controlled programs disabled.
      const base = validatePolicy(policyService.resolve());
      return [validatePolicy({
        ...base,
        ...(access !== 'read' ? { mode: 'danger-full-access' as const } : {}),
        workspaceRoot: project.gitRootPath,
      })];
    }
    const policies: SandboxExecutionPolicy[] = [];
    for (const id of new Set(ids)) {
      signal?.throwIfAborted();
      let session = ctx.sessions.get(SessionId(id));
      if (!session) {
        // A detached native Session is a policy snapshot only: never attached, resumed, or driven.
        const snapshot = await history.read(id, { signal });
        session = Session.create(SessionId(id), snapshot.events, snapshot.header, snapshot.inheritedEventCount);
      }
      policies.push(validatePolicy(policyService.resolve({ session })));
    }
    return policies;
  };
  const checkPaths = async (paths: string[], policies: SandboxExecutionPolicy[], access: GitAccess) => {
    const canonical = await Promise.all(paths.map(canonicalTarget));
    if (access !== 'write') return;
    for (const policy of policies) {
      if (policy.mode === 'danger-full-access') continue;
      const roots = writableRoots(policy);
      invariant(policy.mode !== 'read-only' && canonical.every((path) => roots.some((root) => inside(root, path))),
        'SANDBOX_DENIED', 'The native file policy does not permit every required Git/worktree path.',
      );
    }
  };
  const admissions = new Map<string, { content: string; done: Promise<void> }>();
  const ownPrompts = new PluginPromptLedger();
  /**
   * Admit one queued native prompt under a stable identity, joining an in-flight admission
   * for the same identity. A host-authored prompt is recorded as the host's own work so it
   * does not read as user work; a person-authored prompt stays observable as pending input.
   *
   * Text and uploaded file receipts travel together: an answer that cites files is one
   * native prompt, and the host decides whether that prompt may be admitted at all.
   */
  const admitQueuedPrompt = async (id: string, content: HumanPromptContent, requestId: string, ownWork: boolean): Promise<void> => {
    invariant(content.some(part => part.type === 'file') || content.some(part => part.type === 'text' && part.text.trim()), 'EMPTY_PROMPT', 'A task execution requires a non-empty instruction.');
    invariant(requestId.trim() && !requestId.includes('\0'), 'INVALID_REQUEST_ID', 'A stable non-empty native prompt identity is required.');
    const key = JSON.stringify([id, requestId]);
    const active = admissions.get(key);
    if (active) {
      invariant(active.content === JSON.stringify(content), 'PROMPT_ID_CONFLICT', 'The same prompt identity cannot describe two different instructions.');
      return active.done;
    }
    if (ownWork) ownPrompts.add(id, requestId);
    // Native prompt admission dedupes rpcId in both Inbox lists and durable user/message events.
    // Join in-flight calls too: the SDK checks identity before asynchronous attachment admission.
    const done = (async () => {
      await ctx.sessionController.prompt({
        sessionId: SessionId(id), requestId: requestId as SessionRequestId,
        mode: 'queue',
        content: content.map(part => part.type === 'file' ? { type: 'file' as const, receiptId: part.receiptId as never } : { type: 'text' as const, text: part.text }),
      }, AbortSignal.timeout(READ_TIMEOUT_MS));
    })();
    admissions.set(key, { content: JSON.stringify(content), done });
    try { await done; }
    finally { if (admissions.get(key)?.done === done) admissions.delete(key); }
  };
  const queuedPrompts = createQueuedPromptReader({
    live: id => {
      const agent = ctx.agents.get(SessionId(id));
      return agent === undefined ? undefined : { nextTurn: agent.inbox.nextTurn, nextStep: agent.inbox.nextStep };
    },
  }, ownPrompts);
  const liveFacts = options.conversationFacts === undefined ? undefined : (id: string) => {
    const session = ctx.sessions.get(SessionId(id));
    return session === undefined ? undefined : options.conversationFacts!.read(session);
  };
  const sessionFacts = createNativeSessionFacts({ activity, projections, inspect: id => history.read(id), queuedPrompts, ...(liveFacts === undefined ? {} : { liveFacts }) });
  // A stage instruction wakes its own turn from the next-turn boundary, so the
  // delivery carries a plugin source instead of the human prompt source. The
  // conversation resolves first so a cold session contributes the inbox the host
  // restored to the delivery-identity check.
  const stageDelivery = createStageDelivery({
    resolve: async id => {
      const agent = await resolveAgent(id);
      return {
        agent,
        pending: (requestId: string) => [...agent.inbox.nextTurn, ...agent.inbox.nextStep].some(message =>
          message.source.kind === STAGE_INSTRUCTION_SOURCE_KIND && message.source.requestId === requestId),
      };
    },
    events: async id => (await history.read(id)).events,
    deliver: (target, entry) => { target.agent.followup(createStageInstructionMessage(entry)); },
  });
  /** The listed metadata and the union of listed and live identifiers one scan reads. */
  const listedSessions = async (): Promise<{ items: Map<string, ListedSession>; ids: Set<string> }> => {
    const listed = await ctx.sessionController.list({}, AbortSignal.timeout(READ_TIMEOUT_MS));
    const items = new Map<string, ListedSession>(listed.items.map(item => [String(item.sessionId), item as ListedSession]));
    const ids = new Set<string>([...listed.items.map(item => String(item.sessionId)), ...ctx.sessions.list().map(session => String(session.id))]);
    return { items, ids };
  };
  /**
   * The ownership scan one checkout sharing decision reads. Candidates are the
   * listed projection, the listed cwd, and a native workspace that already assigns
   * the scanned checkout; the live effective directory is a thunk read at the
   * session's ordered decision boundary. Workspace lookups stay serial and the scan
   * reads one path at a time, exactly as the pre-extraction loop did, so no
   * filesystem read runs ahead of the decision that needs it.
   */
  const runScan = async (target: string, items: Map<string, ListedSession>, ids: Set<string>, read: (sessionId: string) => Promise<string>) => {
    const workspaceSessions = new Set<string>();
    const workspaces = typeof ctx.workspaceRegistry.list === 'function' ? ctx.workspaceRegistry.list() : [];
    for (const workspace of workspaces) {
      const path = await directoryPath(workspace.path).catch(() => undefined);
      if (path === target) for (const sessionId of workspace.sessionIds) workspaceSessions.add(String(sessionId));
    }
    const sessions: TopologySession[] = [];
    for (const key of ids) {
      const candidates: string[] = [];
      const item = items.get(key);
      const projected = item?.projections?.values?.workingDirectory;
      if (typeof projected === 'string') candidates.push(projected);
      if (item?.cwd) candidates.push(item.cwd);
      if (workspaceSessions.has(key)) candidates.push(target);
      sessions.push({
        sessionId: key,
        candidates,
        liveDirectory: () => {
          const live = ctx.sessions.get(SessionId(key));
          if (live === undefined) return undefined;
          try { return ctx.workingDirectory.get(live); } catch { return undefined; }
        },
      });
    }
    return scanRelatedSessions(sessions, target, { resolve: directoryPath, read });
  };

  const sessions: SessionPort = {
    async create(projectPath, workspaceId, admit) {
      const cwd = await directoryPath(projectPath);
      // Omitting sessionId is essential: explicit IDs can reuse blank conversations.
      if (admit === undefined || workspaceId === undefined) {
        await admit?.();
        const created = await ctx.sessionController.create(workspaceId ? { workspaceId: workspaceId as never } : { cwd });
        return created.sessionId;
      }
      // The combined host create call attaches membership after an awaited allocation.
      // Split those public operations for guarded callers, using the workspace cwd
      // but never returning the provisional session until it has joined that workspace.
      const workspace = ctx.workspaceRegistry.get(workspaceId as never);
      invariant(workspace, 'WORKSPACE_UNAVAILABLE', 'The target workspace is no longer registered.');
      await admit();
      const created = await ctx.sessionController.create({ cwd: workspace.path });
      try {
        await admit();
        invariant(ctx.workspaceRegistry.get(workspaceId as never) === workspace,
          'WORKSPACE_UNAVAILABLE', 'The target workspace changed during conversation creation.');
        await workspace.attachSession(created.sessionId);
        return created.sessionId;
      } catch (error) {
        try { await sessions.archive(created.sessionId); }
        catch (cleanupError) { ctx.logger.warn('Could not archive an incomplete task conversation: %s', cleanupError); }
        throw error;
      }
    },
    async directory(id) {
      const live = ctx.sessions.get(SessionId(id));
      if (live) return ctx.workingDirectory.get(live);
      const signal = AbortSignal.timeout(READ_TIMEOUT_MS);
      let projection: Awaited<ReturnType<Context['sessionController']['projections']>> | undefined;
      try { projection = await projections(id, signal); }
      catch (error) {
        if (signal.aborted || typeof error === 'object' && error !== null && 'code' in error && error.code === 'gateway/cancelled') throw error;
        // Aggregate projections are optional here; only exact canonical history may replace them.
      }
      if (projection?.kind === 'sequenced' && typeof projection.values.workingDirectory === 'string') {
        absolute(projection.values.workingDirectory);
        return projection.values.workingDirectory;
      }
      // No authoritative projection: this read replays the native history instead.
      // Header-only list cwd and migration cache hints may be stale. Read the exact native observation.
      const cwd = inspectedDirectory(await history.read(id, { signal }));
      invariant(cwd, 'SESSION_CONTEXT_UNAVAILABLE', 'This conversation has no recorded effective project directory.');
      absolute(cwd);
      return cwd;
    },
    async validateDirectory(id, expected) {
      const existing = async (path: string): Promise<string> => {
        try { return await directoryPath(path); }
        catch (error) {
          if (error instanceof KanbanError) throw error;
          throw new KanbanError('SESSION_CONTEXT_UNAVAILABLE', 'The task execution directory is missing or cannot be inspected. Restore its context before running.');
        }
      };
      const target = await existing(expected);
      invariant(target === expected, 'CONTEXT_MISMATCH', 'The expected task execution directory must be canonical.');
      // Read committed state only. Native ensure() may recover to the immutable original cwd; that is not execution admission.
      const observed = await sessions.directory(id);
      invariant(await existing(observed) === target, 'CONTEXT_MISMATCH', 'The native conversation is not in the expected task execution directory.');
      // Detect a native recovery/commit while canonical filesystem checks were awaiting I/O. This is not an atomic filesystem lease.
      invariant(await sessions.directory(id) === observed, 'CONTEXT_CHANGED', 'The native conversation directory changed while execution was being validated.');
      invariant(await existing(expected) === target, 'CONTEXT_CHANGED', 'The expected execution directory changed while it was being validated.');
    },
    async setDirectory(id, path, signal, admit) {
      signal?.throwIfAborted();
      const target = await directoryPath(path);
      invariant(await sessions.isIdle(id), 'SESSION_ACTIVE', 'Wait for the conversation and all owned activity before changing directories.');
      const agent = await resolveAgent(id);
      signal?.throwIfAborted();
      invariant(await sessions.isIdle(id), 'SESSION_ACTIVE', 'Conversation activity resumed before its directory could change.');
      await admit?.();
      signal?.throwIfAborted();
      await ctx.workingDirectory.set(agent, target, signal);
      invariant(ctx.workingDirectory.get(agent.session) === target, 'DIRECTORY_SWITCH_FAILED', 'The native conversation did not commit the requested directory.');
    },
    async isIdle(id) {
      return (await idleReport(id)).idle;
    },
    async idleReport(id) {
      return idleReport(id);
    },
    async cancelJob(id, jobId) {
      const registry = optionalService<JobControlPort>(ctx, 'jobs');
      if (registry === undefined) throw new KanbanError('JOBS_UNAVAILABLE', 'The native background-job registry is unavailable.');
      try {
        return registry.kill(jobId, id, 'Cancelled from Kanban because a saved scripted result awaited delivery.');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes('belongs to another session') || message.includes('unknown job')) {
          throw new KanbanError('JOB_NOT_OWNED', 'The background job does not belong to this conversation.');
        }
        throw new KanbanError('JOB_CANCEL_FAILED', 'The background job could not be cancelled. ' + message);
      }
    },
    async send(id, text, requestId = randomUUID()) {
      return admitQueuedPrompt(id, [{ type: 'text', text }], requestId, true);
    },
    async sendHumanPrompt(id, content, requestId) {
      return admitQueuedPrompt(id, content, requestId, false);
    },
    async title(id, value, admit) {
      const title = value.trim();
      invariant(title !== '' && !value.includes('\0'), 'INVALID_TITLE', 'A conversation title must be nonempty text.');
      if (admit === undefined) {
        await ctx.sessionController.rename({ sessionId: SessionId(id), title });
        return;
      }
      // The controller awaits resolution before renaming. Use the same public
      // title service directly so admission can run after that resolution.
      const { session } = await resolveAgent(id);
      const titles = optionalService<{ rename(session: Session, title: string): unknown }>(ctx, 'sessionTitle');
      invariant(titles, 'TITLE_UNAVAILABLE', 'The native conversation title service is unavailable.');
      await admit();
      titles.rename(session, title);
    },
    async deliverStageInstruction(id, delivery) {
      await stageDelivery(id, delivery);
    },
    async archive(id, options = {}) {
      invariant(await sessions.isIdle(id), 'SESSION_ACTIVE', 'Active conversations cannot be archived by task cleanup.');
      // The plugin's operation lifetime is re-checked after the awaited idleness
      // read and immediately before the durable write, so a pass that was cancelled
      // or disposed during that read cannot still archive.
      options.beforeMutation?.();
      // Native archive checks its waterfall again; no stopActivity and no log deletion.
      await ctx.workspaceRegistry.archiveSession(SessionId(id));
    },
    async facts(id) {
      return sessionFacts.read(id);
    },
    // Exact presence, not an aggregate: an unrelated queued prompt must not keep this
    // request's wait alive after its own prompt was removed.
    promptQueued(id, requestId) {
      const agent = ctx.agents.get(SessionId(id));
      if (agent === undefined) return undefined;
      return [...agent.inbox.nextTurn, ...agent.inbox.nextStep].some(message => {
        return promptIdentity(message) === requestId || stageInstructionQueued(message, requestId);
      });
    },
    async locate(id) {
      // Metadata only: the artifact path and its revision, never the log body.
      return history.locate(id);
    },
    live(id) {
      return ctx.sessions.get(SessionId(id)) !== undefined;
    },
    async directories(within?: string) {
      const target = within ? await directoryPath(within) : undefined;
      const { items, ids } = await listedSessions();
      if (target === undefined) {
        const result: Array<{ sessionId: string; directory: string }> = [];
        for (const id of ids) result.push({ sessionId: id, directory: await sessions.directory(id) });
        return result;
      }
      return runScan(target, items, ids, id => sessions.directory(id));
    },
    async topology(within?: string) {
      const target = within ? await directoryPath(within) : undefined;
      const { items, ids } = await listedSessions();
      const lineage: Array<{ sessionId: string; parentSessionId?: string; origin?: 'subagent' }> = [];
      for (const key of ids) {
        const item = items.get(key);
        const live = ctx.sessions.get(SessionId(key));
        const parent = item?.parentSessionId !== undefined
          ? String(item.parentSessionId)
          : live?.header.parentSession !== undefined ? String(live.header.parentSession) : undefined;
        const origin = item?.origin ?? live?.header.origin;
        lineage.push({ sessionId: key, ...(parent ? { parentSessionId: parent } : {}), ...(origin ? { origin } : {}) });
      }
      if (target === undefined) return { related: [], lineage };
      return { related: await runScan(target, items, ids, id => sessions.directory(id)), lineage };
    },
  };
  /**
   * The `-c` overrides an unconfined worktree command needs, read from the repository
   * immediately before it runs. Its own location and each existing directory it names,
   * such as a checkout being removed, can each carry repository configuration.
   */
  const hardenWorktreeCommand = async (args: string[], cwd: string, lifetime: AbortSignal, timeout: AbortSignal): Promise<string[]> => {
    const locations = new Set<string>();
    for (const arg of args) {
      if (!isAbsolute(arg)) continue;
      const entry = await stat(arg).catch((error: unknown) => {
        if (record(error) && error.code === 'ENOENT') return undefined;
        throw error;
      });
      if (entry?.isDirectory()) locations.add(arg);
    }
    if (locations.size === 0) locations.add(cwd);
    const entries = [];
    for (const location of locations) {
      const result = await executeCommand(['git', '-C', location, ...FILTER_CONFIG_ARGS], cwd, undefined, lifetime, timeout);
      // Exit 1 means no filter setting exists; anything else leaves the configuration unknown.
      if (result.exitCode !== 0 && result.exitCode !== 1) throw new KanbanError('GIT_FAILED', 'Git configuration could not be read before a worktree action.', { exitCode: result.exitCode, stderr: result.stderr });
      entries.push(...parseScopedConfig(result.stdout));
    }
    return worktreeHardening(entries);
  };
  /** Refuse a worktree command whose validated path now resolves elsewhere, such as through a swapped-in symlink. */
  const assertCanonicalArguments = async (args: string[]) => {
    for (const arg of args) {
      if (!isAbsolute(arg)) continue;
      if (await canonicalTarget(arg) !== arg) throw new KanbanError('PATH_CHANGED', 'A worktree path changed after it was validated.', { path: arg });
    }
  };
  const executor: GitExecutor = {
    async assertPolicy(project, paths, ids, access) {
      await checkPaths(paths, await policiesFor(project, ids, undefined, access), access);
    },
    async run(project, args, ids, signal, access = 'read', deadline = 'read', admit) {
      signal?.throwIfAborted();
      invariant(args.every((arg) => typeof arg === 'string' && !arg.includes('\0')), 'INVALID_GIT_ARGUMENT', 'Git arguments must be exact strings without NUL bytes.');
      const timeout = AbortSignal.timeout(GIT_DEADLINE_MS[deadline]);
      const lifetime = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const cwd = await directoryPath(project.gitRootPath);
      const policy = commonPolicy(await policiesFor(project, ids, lifetime, access));
      let wrapped: ConfinedArgv | undefined;
      let argv = ['git', ...args];
      if (policy.mode !== 'danger-full-access') {
        const sandbox = ctx.get('sandbox');
        invariant(sandbox, 'SANDBOX_UNAVAILABLE', 'A native confinement backend is required for this Git operation.');
        wrapped = await sandbox.confine(argv, { ...policy, mode: policy.mode }, lifetime);
        // Partial enforcement from any backend is accepted here and only here. The Windows ACL
        // backend leaves reads unconfined and cannot stop an NTFS hard link from aliasing an
        // outside file, and an older Landlock ABI leaves its own gaps; those gaps matter for
        // untrusted code, while this argv is built by the plugin itself. Writes stay fenced to
        // the policy's workspace. Scripted stages run user code and still require full.
        invariant(wrapped.enforcement === 'full' || wrapped.enforcement === 'partial',
          'SANDBOX_INCOMPLETE', 'The native backend cannot enforce this Git operation.');
        invariant(wrapped.argv.length > 0 && wrapped.argv.every((part) => typeof part === 'string' && !part.includes('\0')),
          'SANDBOX_UNAVAILABLE', 'The native confinement backend returned invalid runner arguments.');
        argv = wrapped.argv;
      } else if (access === 'worktree') {
        argv = ['git', ...await hardenWorktreeCommand(args, cwd, lifetime, timeout), ...args];
        await assertCanonicalArguments(args);
      }
      await admit?.();
      lifetime.throwIfAborted();
      return executeCommand(argv, cwd, wrapped, lifetime, timeout);
    },
  };
  type WorkspaceRecord = {
    id: unknown; path: string; title: string; sessionIds: readonly unknown[];
    hidden?: boolean;
    setTitle?: (title: string) => Promise<void>;
    setHidden?: (hidden: boolean) => Promise<void>;
  };
  type WorkspaceCreateOptions = { title?: string; hidden?: boolean };
  type WorkspaceOptionsRegistry = { create(path: string, options?: WorkspaceCreateOptions): Promise<WorkspaceRecord> };
  const optionsRegistry = ctx.workspaceRegistry as unknown as WorkspaceOptionsRegistry;
  let hiddenSupport: boolean | undefined;
  /**
   * Workspace visibility lives on the Workspace entity, not on the registry.
   * Detect it from a resolved, listed, or created entity and cache the answer;
   * an empty registry leaves it unknown until the first entity exists.
   */
  const detectHiddenSupport = (workspace?: WorkspaceRecord): boolean => {
    if (hiddenSupport !== undefined) return hiddenSupport;
    if (workspace) {
      hiddenSupport = typeof workspace.setHidden === 'function';
      return hiddenSupport;
    }
    const listed = typeof ctx.workspaceRegistry.list === 'function' ? ctx.workspaceRegistry.list() as unknown as WorkspaceRecord[] : [];
    if (listed.length > 0) hiddenSupport = listed.some(value => typeof value.setHidden === 'function');
    return hiddenSupport === true;
  };
  const workspaceInfo = (value: WorkspaceRecord) => ({ id: String(value.id), path: value.path, title: value.title, sessionIds: value.sessionIds.map(String), hidden: value.hidden === true });
  const workspaces: WorkspacePort = {
    get supportsHidden() { return detectHiddenSupport(); },
    async ensure(path, options = {}) {
      const existing = await ctx.workspaceRegistry.resolveByPath(path);
      if (existing) {
        const value = existing as unknown as WorkspaceRecord;
        detectHiddenSupport(value);
        return { workspace: workspaceInfo(value), owned: false };
      }
      await options.admit?.();
      if (detectHiddenSupport()) {
        const created = await optionsRegistry.create(path, {
          ...(options.title !== undefined ? { title: options.title } : {}),
          ...(options.hidden !== undefined ? { hidden: options.hidden } : {}),
        });
        return { workspace: workspaceInfo(created), owned: true };
      }
      const created = await ctx.workspaceRegistry.create(path, options.title) as unknown as WorkspaceRecord;
      const canHide = typeof created.setHidden === 'function';
      detectHiddenSupport(created);
      if (canHide && options.title !== undefined && created.title !== options.title && typeof created.setTitle === 'function') {
        // A capable registry reads a positional argument as its options object, so the
        // requested title was ignored; repair it through the entity before hiding.
        await options.admit?.();
        try { await created.setTitle(options.title); } catch { /* keep the fallback title */ }
      }
      if (canHide && options.hidden === true && created.setHidden) {
        // The coordinator retries and reports a failed hide; creation itself still succeeds.
        await options.admit?.();
        try { await created.setHidden(true); } catch { /* reported by WorkspaceCoordinator */ }
      }
      return { workspace: workspaceInfo(created), owned: true };
    },
    get(id) {
      const value = ctx.workspaceRegistry.get(id as never) as unknown as WorkspaceRecord | undefined;
      if (!value) return undefined;
      detectHiddenSupport(value);
      return workspaceInfo(value);
    },
    async setHidden(id, hidden) {
      const value = ctx.workspaceRegistry.get(id as never) as unknown as WorkspaceRecord | undefined;
      if (!value) return;
      detectHiddenSupport(value);
      if (typeof value.setHidden !== 'function') return;
      await value.setHidden(hidden);
    },
    async delete(id) { await ctx.workspaceRegistry.delete(id as never); },
  };
  return { sessions, executor, workspaces, probe: createHostProjectProbe() };
}