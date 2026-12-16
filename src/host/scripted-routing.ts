import { randomUUID } from 'node:crypto';
import { evaluateScriptedHold, type ScriptedHoldInput, type HoldConversation } from '../domain/scripted-hold.js';
import { resolveStageTarget } from '../domain/stage-identity.js';
import { bindHandoffParameterValues, declaredParameterNames } from '../domain/scripted-parameters.js';
import { entryInstruction } from '../domain/stage-entry.js';
import { placeTask } from '../domain/hub-operations.js';
import { commitCoordinationRelease, currentStageIdentity, evaluateCoordinationEntry, withholdEntryFact } from '../domain/coordination-plan.js';
import type { ScriptedHold } from '../shared/scripted.js';
import type { PendingUserWork, PendingUserWorkKind, Task } from '../shared/types.js';
import type { StageEntryOrigin } from '../shared/task-history.js';
import type { SessionPort } from '../shared/ports.js';
import type { HubRepository, LocatedTask, LocatedTaskView } from './hub-repository.js';
import type { SupervisorRoute, SupervisorRouteOutcome } from './scripted-supervisor.js';

export interface ScriptedRoutingPorts {
  hubs: HubRepository;
  sessions: Pick<SessionPort, 'isIdle'> & Partial<Pick<SessionPort, 'idleReport'>>;
  pending(task: Task): Promise<PendingUserWork>;
  reserved?(taskId: string): boolean;
  notify?(): void;
  /** Report one accepted placement, so the host can release or discard its held messages. */
  placed?(taskId: string, columnId: string): void;
  now?(): string;
  /** Whether a card waits for the person, from facts already resolved; absent counts a card as working. */
  ownerWaiting?(taskId: string): boolean;
}
function sameContext(left: LocatedTaskView, right: LocatedTaskView): boolean {
  return left.project.projectPath === right.project.projectPath && left.task.effectiveCwd === right.task.effectiveCwd
    && JSON.stringify(left.task.sessionIds) === JSON.stringify(right.task.sessionIds)
    && JSON.stringify(left.task.closedSessionIds) === JSON.stringify(right.task.closedSessionIds);
}
/**
 * The facts one refusal reads. Conversation reports are the caller's observation, so the
 * final transactional check passes none and re-decides only what it can re-read itself.
 */
function holdInput(located: LocatedTaskView, request: SupervisorRoute, pending: readonly PendingUserWorkKind[], conversations: readonly HoldConversation[], at: string, reserved: boolean): ScriptedHoldInput {
  const task = located.task;
  return {
    task: {
      operation: task.operation, worktree: task.worktree, sessionIds: task.sessionIds, closedSessionIds: task.closedSessionIds, effectiveCwd: task.effectiveCwd,
      ...(task.pendingTransition === undefined ? {} : { pendingTransition: task.pendingTransition }),
      ...(task.autoMode === undefined ? {} : { autoMode: task.autoMode }),
      ...(task.stageEntry === undefined ? {} : { stageEntry: task.stageEntry }),
      ...(task.scripted === undefined ? {} : { scripted: task.scripted }),
    },
    project: { ...(located.project.operation === undefined ? {} : { operation: located.project.operation }), ...(located.project.projectPath === undefined ? {} : { projectPath: located.project.projectPath }) },
    request: { control: request.control, result: request.result },
    reserved,
    pending,
    conversations,
    at,
  };
}

/** Settle one saved result into an exact destination entry. Native delivery is a later entry-bound effect. */
export function createScriptedRouter(ports: ScriptedRoutingPorts): (request: SupervisorRoute) => Promise<SupervisorRouteOutcome> {
  return async request => {
    const taskId = request.located.task.id;
    const now = () => ports.now?.() ?? new Date().toISOString();
    // A request that lost its authority or its context is retried on the next event; it is
    // never presented as a durable hold, because the replacement entry owns the outcome.
    const held = (value?: ScriptedHold): SupervisorRouteOutcome => value === undefined || value.code === 'stale-authority' ? { status: 'held' } : { status: 'held', hold: value };
    const unreadable = (): SupervisorRouteOutcome => ({ status: 'held', hold: { code: 'conversation-unreadable', at: now() } });
    // The router only reads these values and re-reads after every await; the placement below
    // works on the transaction's own draft. Stored objects are replaced on commit, so a view
    // held across an await is the state of the moment it was read, as a copy would be.
    const initial = ports.hubs.findTaskView(taskId);
    if (!initial || request.signal.aborted) return { status: 'held' };
    const reserved = () => ports.reserved?.(taskId) === true;
    const conversations: HoldConversation[] = [];
    let refused = false;
    for (const sessionId of initial.task.sessionIds) {
      if (initial.task.closedSessionIds.includes(sessionId)) continue;
      const latest = ports.hubs.findTaskView(taskId);
      if (!latest || request.signal.aborted) return { status: 'held' };
      if (!sameContext(initial, latest)) return { status: 'held' };
      // Authority, context and task-level guards are re-decided before every awaited conversation read.
      const before = evaluateScriptedHold(holdInput(latest, request, [], conversations, now(), reserved()));
      if (before) return held(before);
      let report: { idle: boolean; blockers: HoldConversation['blockers'] };
      try {
        report = ports.sessions.idleReport !== undefined
          ? await ports.sessions.idleReport(sessionId)
          : { idle: await ports.sessions.isIdle(sessionId), blockers: [] };
      } catch { return unreadable(); }
      if (request.signal.aborted) return { status: 'held' };
      conversations.push({ sessionId, ...report });
      // Delivery is already refused; the remaining conversations cannot change that verdict.
      if (!report.idle) { refused = true; break; }
    }
    const afterReads = ports.hubs.findTaskView(taskId);
    if (!afterReads || request.signal.aborted || !sameContext(initial, afterReads)) return { status: 'held' };
    const structural = evaluateScriptedHold(holdInput(afterReads, request, [], conversations, now(), reserved()));
    if (structural) return held(structural);
    if (refused) return { status: 'held' };
    // Pending user work is the authoritative task-wide value, and it is read after the
    // awaited conversation reads so work admitted during them is seen by this admission.
    let pending: PendingUserWork;
    try { pending = await ports.pending(afterReads.task); } catch { return unreadable(); }
    // Re-read the task once more: the pending source awaited above can itself be slow.
    const afterPending = ports.hubs.findTaskView(taskId);
    if (!afterPending || request.signal.aborted || !sameContext(initial, afterPending)) return { status: 'held' };
    const heldAfterReads = evaluateScriptedHold(holdInput(afterPending, request, pending.kinds, conversations, now(), reserved()));
    if (heldAfterReads) return held(heldAfterReads);
    let placedColumnId: string | undefined;
    const outcome = await ports.hubs.transact(initial.hubId, hub => {
      const task = hub.tasks.find(value => value.id === taskId);
      const board = task && hub.boards.find(value => value.id === task.boardId);
      const project = task && hub.projects.find(value => value.id === task.projectId);
      if (!task || !board || !project) return { status: 'held' } as const;
      const latest: LocatedTaskView = { hubId: hub.id, hub, task, board, project };
      if (request.signal.aborted || !sameContext(initial, latest)) return { status: 'held' } as const;
      // Re-read only what this transaction can observe; the conversation reports belong to
      // the awaited admission above and native delivery enforces its own idleness.
      const inside = evaluateScriptedHold(holdInput(latest, request, [], [], now(), reserved()));
      if (inside) return { status: 'held' } as const;
      const control = task.scripted!; const result = control.result!; const capture = control.capture;
      // Read the durable trusted mapping, never the saved stage's current definition or a human override.
      const target = capture?.exits[result.exit];
      if (!target || capture?.fingerprint !== request.capture.fingerprint || result.target?.stageIdentity !== target.stageIdentity) {
        return { status: 'failed', error: { code: 'INVALID_CAPTURED_ROUTE', message: 'The saved result does not identify an approved captured destination.' } } as const;
      }
      const destination = resolveStageTarget(board, target);
      if (!destination || destination.id === task.columnId) return { status: 'failed', error: { code: 'SCRIPTED_TARGET_REMOVED', message: 'The captured destination no longer exists as the same stage. Repair the workflow and retry delivery explicitly.' } } as const;
      // The saved result is an authorized entry: a matching plan gate is enforced
      // before placement and keeps the result where it is until the milestone lands.
      const coordination = evaluateCoordinationEntry(hub, board, taskId, destination.id, ports.ownerWaiting === undefined ? {} : { nativeBusy: ports.ownerWaiting });
      const fromColumnId = task.columnId;
      const instruction = entryInstruction(destination);
      const declared = destination.scripted === undefined ? [] : declaredParameterNames(destination.scripted.params);
      const bound = bindHandoffParameterValues(declared, result.params);
      if (!bound.ok) return { status: 'failed', error: { code: 'INVALID_HANDOFF_PARAMETERS', message: bound.message } } as const;
      const at = ports.now?.() ?? new Date().toISOString();
      // The saved result names the exit that routed the card; the reserved error
      // route records itself as such.
      const origin: StageEntryOrigin = result.synthetic === true ? `error:${result.exit}` : `script:${result.exit}`;
      // A scripted entry has no separate agent turn: its release is recorded with
      // the no-turn outcome and, when the destination owns an instruction, the
      // paragraph rides the handoff text that entry already carries.
      let releaseParagraph: string | undefined;
      let releaseRecord: { entryId?: string } | undefined;
      if (coordination.kind === 'release') {
        const stageIdentity = currentStageIdentity(board, destination.id);
        if (stageIdentity !== undefined) {
          const release = commitCoordinationRelease(hub, { planId: coordination.planId, gateId: coordination.gateId, planRevision: coordination.planRevision, taskId, columnId: destination.id, stageIdentity, paragraph: coordination.paragraph, paragraphDelivered: coordination.paragraphDelivered, outcome: instruction === undefined ? 'no-turn' : 'pending', ...(instruction === undefined ? {} : { requestId: result.deliveryId ?? result.id }) }, { id: () => randomUUID(), now });
          releaseParagraph = coordination.paragraphDelivered === 'entry' ? release.paragraph : undefined;
          releaseRecord = release as { entryId?: string };
        }
      }
      placeTask(hub, taskId, destination.id, 'start', Date.parse(at), { at, origin, ...(Object.keys(bound.values).length === 0 ? {} : { parameters: bound.values }) });
      // A held entry places the card and waits there: the handoff and the destination script
      // are delivered by the release, so a saved result never stays stranded at the source.
      if (coordination.kind === 'hold' && task.stageEntry !== undefined) {
        withholdEntryFact(hub, task.stageEntry.id);
        task.heldEntry = { entryId: task.stageEntry.id, columnId: destination.id, hold: { ...coordination.hold, at }, mode: 'move', since: at, fromColumnId };
      }
      // Bind the committed release to the destination entry the placement established,
      // so the handoff admission and any startup reconciliation find this exact entry.
      if (releaseRecord !== undefined && hub.tasks.find(value => value.id === taskId)?.stageEntry !== undefined) releaseRecord.entryId = hub.tasks.find(value => value.id === taskId)!.stageEntry!.id;
      placedColumnId = destination.id;
      // The result receipt and destination entry/handoff share this one task transaction.
      // The handoff keeps every sent value for context and history; only declared
      // names were written to the entry above.
      // The handoff text is kept on the held entry and surfaced only once the entry is released.
      task.scriptedHandoff = { id: result.deliveryId ?? result.id, entryId: task.stageEntry!.id,
        executionId: control.executionId, fromColumnId, columnId: destination.id, exit: result.exit, message: result.message, at,
        ...(result.params === undefined ? {} : { params: result.params }),
        ...(instruction === undefined ? {} : { instruction: releaseParagraph === undefined ? instruction : instruction + '\n\n' + releaseParagraph }) };
      return { status: 'accepted' } as const;
    });
    if (outcome.status === 'accepted') { ports.notify?.(); if (placedColumnId !== undefined) ports.placed?.(taskId, placedColumnId); }
    return outcome;
  };
}