import type { FirstExecutionOutcome, Problem, Task } from '../shared/types.js';

/**
 * The durable identity of one tool-created first start: the instructed entry the
 * creation persisted and the exact instruction it reviewed. The host never derives
 * this again from the caller's board or a newer workflow snapshot.
 */
export interface FirstStartIdentity { columnId: string; enteredAt: number; instruction: string; deliveryId: string }

/** The identity of the start a task still carries, if any. */
export function firstStartIdentity(task: Pick<Task, 'firstStart'>): FirstStartIdentity | undefined {
  const record = task.firstStart;
  return record === undefined ? undefined : { columnId: record.columnId, enteredAt: record.enteredAt, instruction: record.instruction, deliveryId: record.deliveryId };
}

/** The creation-triggered start outcome a detailed read reports; absent means none applies. */
export function firstExecutionOutcome(task: Pick<Task, 'firstStart'>): FirstExecutionOutcome {
  const record = task.firstStart;
  if (record === undefined) return { status: 'not-applicable' };
  return {
    status: record.status,
    ...(record.error === undefined ? {} : { error: record.error }),
    ...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }),
  };
}

/**
 * Settle one queued start, but only while it is still pending for the identity it
 * was recorded with. A start whose record was replaced belongs to another entry and
 * must never transfer its outcome here.
 */
export function settleFirstStart(
  task: Pick<Task, 'firstStart'>,
  identity: FirstStartIdentity,
  outcome: { status: 'dispatched' | 'failed'; sessionId?: string; error?: Problem },
  at: string,
): boolean {
  const record = task.firstStart;
  if (record === undefined || record.status !== 'pending') return false;
  if (record.columnId !== identity.columnId || record.enteredAt !== identity.enteredAt || record.deliveryId !== identity.deliveryId) return false;
  record.status = outcome.status;
  if (outcome.sessionId !== undefined) record.sessionId = outcome.sessionId;
  if (outcome.error !== undefined) record.error = outcome.error;
  record.at = at;
  return true;
}
/**
 * Apply the outcome of a released planned first execution. It settles only the
 * exact retained identity and never downgrades an accepted start.
 */
export function settleDeferredFirstStart(task: Pick<Task, 'deferredFirstStart'>, deliveryId: string, outcome: { status: 'started' | 'failed'; sessionId?: string; error?: Problem }, at: string): boolean {
  const deferred = task.deferredFirstStart;
  if (deferred === undefined || deferred.deliveryId !== deliveryId || (deferred.status !== 'held' && deferred.status !== 'released')) return false;
  if (outcome.status === 'started') {
    deferred.status = 'started';
    if (outcome.sessionId !== undefined) deferred.sessionId = outcome.sessionId;
    delete deferred.error;
  } else {
    deferred.status = 'failed';
    if (outcome.error !== undefined) deferred.error = outcome.error;
  }
  deferred.at = at;
  return true;
}
