import type { AdvanceOrigin, AutoModePauseReason, Board, ConversationFacts, HubTask } from '../shared/types.js';
import { KanbanError } from '../shared/errors.js';
import { openSessionIds } from '../shared/conversations.js';
import { resolveAdvanceDecision, type AutoAdvancePlan } from '../domain/auto-advance.js';
import { advanceArmed, resolveAdvanceRoute } from '../domain/transition-route.js';
import { ownsStage } from '../domain/conversation-role.js';

/** Delay before a completed turn is evaluated, so the native activity projection has settled. */
export const TURN_ADVANCE_SETTLE_MS = 250;
/** Bounded re-reads while the ending conversation itself still reports activity. */
export const TURN_ADVANCE_SETTLE_ATTEMPTS = 3;

const PAUSE_REASONS: Readonly<Record<string, AutoModePauseReason>> = {
  error: 'turn-error',
  blocked: 'turn-blocked',
  aborted: 'turn-aborted',
  'max-tokens': 'turn-max-tokens',
};

/** The recorded pause for a turn ending that is not `completed`, or undefined for completed. */
export function pauseReasonFor(kind: string): AutoModePauseReason | undefined {
  return PAUSE_REASONS[kind];
}

/** The `turn/end` reason kind, or undefined when the value is not a turn boundary. */
export function turnEndReason(event: unknown): string | undefined {
  if (typeof event !== 'object' || event === null) return undefined;
  const value = event as { type?: unknown; data?: unknown };
  if (value.type !== 'turn/end') return undefined;
  const data = typeof value.data === 'object' && value.data !== null ? value.data as { reason?: unknown } : undefined;
  const reason = data !== undefined && typeof data.reason === 'object' && data.reason !== null ? data.reason as { kind?: unknown } : undefined;
  return typeof reason?.kind === 'string' ? reason.kind : undefined;
}

/** The event identity used to ignore a duplicated observation of the same turn boundary. */
export function turnEndKey(sessionId: string, event: unknown): string | undefined {
  if (turnEndReason(event) === undefined) return undefined;
  const seq = (event as { seq?: unknown }).seq;
  return typeof seq === 'number' && Number.isSafeInteger(seq) ? sessionId + ':' + seq : undefined;
}

export interface TurnAdvanceTaskView { task: Readonly<HubTask>; board: Readonly<Board> }

export interface TurnAdvancePorts {
  /** The task and board that own a conversation, when any. */
  locateBySession(sessionId: string): TurnAdvanceTaskView | undefined;
  locate(taskId: string): TurnAdvanceTaskView | undefined;
  facts(sessionId: string): Promise<ConversationFacts>;
  /**
   * Persist one durable advance and dispatch it; throws when nothing was admitted.
   * `isCurrent` reports whether the settle that produced the plan is still the
   * latest for the task, so an admission queued behind a pause or resume drops the
   * turn it no longer owns.
   */
  admit(taskId: string, plan: AutoAdvancePlan, origin: AdvanceOrigin, isCurrent: () => boolean, ownerSessions: readonly string[]): Promise<void>;
  pause(taskId: string, reason: AutoModePauseReason, message: string | undefined, expectedColumnId: string): Promise<void>;
  schedule(callback: () => void): unknown;
  cancel(handle: unknown): void;
  report(error: unknown): void;
}

interface QueuedTask { sessions: Set<string>; attempts: number; generation: number }

/**
 * Turns live turn boundaries into automatic advances. It owns only the trigger
 * policy: reason filtering, the settle delay, duplicate handling, and the
 * admission hand-off. The advance decision is the pure domain rule, and
 * persistence and execution stay with the injected ports.
 */
export class TurnAdvanceCoordinator {
  private readonly handled = new Set<string>();
  private readonly queued = new Map<string, QueuedTask>();
  private readonly generations = new Map<string, number>();
  private timer: unknown;
  private armed = false;
  private disposed = false;

  constructor(private readonly ports: TurnAdvancePorts) {}

  /** Observe one native session event; only an open task conversation's turn end matters. */
  observe(sessionId: string, event: unknown): void {
    if (this.disposed) return;
    const kind = turnEndReason(event);
    const key = turnEndKey(sessionId, event);
    if (kind === undefined || key === undefined) return;
    const located = this.ports.locateBySession(sessionId);
    if (!located || !openSessionIds(located.task).includes(sessionId)) return;
    // Only the conversation that owns the current stage arms an advance: a side
    // conversation, a reply to a finished agent, or a cross-card message turn never
    // moves the task, while every conversation still counts for the holds below.
    if (!ownsStage(located.task, located.board.workflow, located.task.columnId, sessionId)) return;
    if (!advanceArmed(located.board.workflow, located.task)) return;
    if (this.handled.has(key)) return;
    this.handled.add(key);
    if (this.handled.size > 1024) {
      for (const oldest of this.handled) {
        this.handled.delete(oldest);
        if (this.handled.size <= 768) break;
      }
    }
    if (kind === 'completed') {
      const entry = this.queued.get(located.task.id) ?? { sessions: new Set<string>(), attempts: 0, generation: this.generations.get(located.task.id) ?? 0 };
      entry.sessions.add(sessionId);
      this.queued.set(located.task.id, entry);
      this.arm();
      return;
    }
    const reason = pauseReasonFor(kind);
    if (reason === undefined) return;
    // A diagnostic pause lives inside the auto-mode record, and a task whose auto
    // mode is disabled has none: the declaration survives the turn and the next
    // completed turn still acts on it.
    if (located.task.autoMode?.enabled !== true) return;
    void this.ports.pause(located.task.id, reason, undefined, located.task.columnId).catch(error => this.ports.report(error));
  }

  /** Drop a queued settle for one task; used when auto mode is disabled. */
  forget(taskId: string): void {
    this.queued.delete(taskId);
    this.generations.set(taskId, (this.generations.get(taskId) ?? 0) + 1);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.armed) this.ports.cancel(this.timer);
    this.timer = undefined;
    this.armed = false;
    this.queued.clear();
    this.handled.clear();
    this.generations.clear();
  }

  private arm(): void {
    if (this.disposed || this.armed) return;
    this.armed = true;
    this.timer = this.ports.schedule(() => {
      this.armed = false;
      this.timer = undefined;
      void this.settle();
    });
  }

  private async settle(): Promise<void> {
    if (this.disposed) return;
    const entries = [...this.queued];
    this.queued.clear();
    let retry = false;
    for (const [taskId, entry] of entries) {
      try {
        if (this.disposed) return;
        if ((this.generations.get(taskId) ?? 0) !== entry.generation) continue;
        const located = this.ports.locate(taskId);
        if (!located || !advanceArmed(located.board.workflow, located.task)) continue;
        const facts = await this.readTaskFacts(located.task);
        if (this.disposed) return;
        if ((this.generations.get(taskId) ?? 0) !== entry.generation) continue;
        // A failed read is not idle: report it and let the next completed turn re-evaluate.
        if (facts === undefined) continue;
        const decision = resolveAdvanceDecision(located.task, facts);
        if (decision.kind === 'busy') continue;
        // Pending user work is a hold, not a retry: nothing is admitted, nothing is recorded.
        if (decision.kind === 'pending') continue;
        // The owner is re-read after the facts: a task that moved while the turn was
        // settling must not be advanced by a conversation that no longer owns its stage.
        const owns = [...entry.sessions].some(sessionId => ownsStage(located.task, located.board.workflow, located.task.columnId, sessionId));
        if (!owns) continue;
        if (decision.kind === 'running') {
          if (decision.sessions.some(sessionId => entry.sessions.has(sessionId))
            && entry.attempts + 1 < TURN_ADVANCE_SETTLE_ATTEMPTS) {
            this.queued.set(taskId, { sessions: entry.sessions, attempts: entry.attempts + 1, generation: entry.generation });
            retry = true;
          }
          continue;
        }
        await this.advance(located.task, located.board, entry.generation, [...entry.sessions]);
      } catch (error) {
        this.ports.report(error);
      }
    }
    if (retry && !this.disposed) this.arm();
  }

  /** Read every conversation of the task, including a closed one, which still owes the user input. */
  private async readTaskFacts(task: HubTask): Promise<ReadonlyMap<string, ConversationFacts> | undefined> {
    try {
      const entries = await Promise.all(task.sessionIds.map(async sessionId => [sessionId, await this.ports.facts(sessionId)] as const));
      return new Map(entries);
    } catch (error) {
      this.ports.report(error);
      return undefined;
    }
  }

  private async advance(task: HubTask, board: Board, generation: number, ownerSessions: readonly string[]): Promise<void> {
    if (this.disposed) return;
    const route = resolveAdvanceRoute(board.workflow, task);
    if (route.kind === 'none') return;
    // A recorded transition that no longer resolves is a workflow-edit condition,
    // not an admission failure: it pauses with its own reason and never retries.
    if (route.kind === 'stale') {
      if (task.autoMode?.enabled !== true) return;
      try { await this.ports.pause(task.id, 'transition-stale', route.message, task.columnId); }
      catch (error) { this.ports.report(error); }
      return;
    }
    // The origin says which arming condition must still hold when the admission
    // runs: an auto-mode task advances for every completed turn, while a declared
    // transition advances the one turn that follows it.
    const origin: AdvanceOrigin = task.autoMode?.enabled === true ? 'auto' : 'agent';
    try {
      // The admission runs behind the command lane, so it re-reads this predicate
      // right before it decides; a forget after the settle still wins.
      await this.ports.admit(task.id, route.plan, origin, () => (this.generations.get(task.id) ?? 0) === generation, ownerSessions);
    } catch (error) {
      this.ports.report(error);
      if (task.autoMode?.enabled !== true) return;
      const message = error instanceof Error ? error.message : String(error);
      const reason: AutoModePauseReason = error instanceof KanbanError && error.code === 'TRANSITION_STALE' ? 'transition-stale' : 'advance-failed';
      try { await this.ports.pause(task.id, reason, message, task.columnId); }
      catch (failure) { this.ports.report(failure); }
    }
  }
}
