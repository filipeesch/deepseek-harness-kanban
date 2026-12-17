import type { SessionPort } from '../../shared/ports.js';
import type { HubTask, TransferActiveReason } from '../../shared/types.js';

/**
 * The one definition of an active task for a transfer.
 *
 * The export gate lists every active task before anything is read, and the
 * exporter evaluates the same function again around each task it reads, so a task
 * that became active in between fails the export instead of being copied half-way.
 */

/** The reasons a task's own record gives, without asking any conversation. */
export function recordActivityReasons(task: Readonly<HubTask>): TransferActiveReason[] {
  const reasons: TransferActiveReason[] = [];
  if (task.operation !== null && task.operation !== undefined) reasons.push('checkout-operation');
  if (task.pendingTransition !== undefined) reasons.push('pending-transition');
  if (task.scripted !== undefined || task.scriptedHandoff !== undefined) reasons.push('scripted');
  if (task.firstStart !== undefined && task.firstStart.status === 'pending') reasons.push('first-start');
  if (task.deferredFirstStart !== undefined) reasons.push('first-start');
  // A message the task holds for a later stage, or an entry a Coordination Plan holds back, is work in flight
  // that an import would drop, so it is a reason to wait instead of a loss to report afterwards.
  if (task.heldMessages !== undefined && task.heldMessages.length > 0) reasons.push('held-message');
  if (task.heldEntry !== undefined) reasons.push('held-entry');
  return reasons;
}

/** The conversations that can still run: closed ones never count. */
export function openConversationIds(task: Readonly<Pick<HubTask, 'sessionIds'>>): readonly string[] {
  return task.sessionIds;
}

/** What the conversation check needs from the native host. */
export type ConversationActivityPort = Pick<SessionPort, 'isIdle'> & Partial<Pick<SessionPort, 'idleReport'>>;

/**
 * Every reason one task is active, from its record and from its open conversations.
 *
 * A conversation whose state cannot be read fails closed as a running turn: an
 * export that cannot prove a conversation quiet must not copy it.
 */
export async function taskActivityReasons(task: Readonly<HubTask>, sessions: ConversationActivityPort): Promise<TransferActiveReason[]> {
  const reasons = new Set<TransferActiveReason>(recordActivityReasons(task));
  for (const sessionId of openConversationIds(task)) {
    try {
      if (sessions.idleReport !== undefined) {
        const report = await sessions.idleReport(sessionId);
        for (const blocker of report.blockers) {
          // A pending question or approval is a conversation parked on the person, which is a
          // stable state to copy; every other family is work that can still change the log.
          if (blocker.family === 'question' || blocker.family === 'approval') continue;
          if (blocker.family === 'turn' || blocker.family === 'inbox') reasons.add('turn');
          else if (blocker.family === 'subagent') reasons.add('subagent');
          else reasons.add('job');
        }
        if (!report.idle && report.blockers.length === 0) reasons.add('turn');
      } else if (!await sessions.isIdle(sessionId)) reasons.add('turn');
    } catch { reasons.add('turn'); }
  }
  return [...reasons];
}
