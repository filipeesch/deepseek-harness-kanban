import type { Column, Task } from '../shared/types.js';

/** The raw entry instruction bytes, or undefined when the stage has none. */
export function entryInstruction(column: Pick<Column, 'onEnterPrompt'> | undefined): string | undefined {
  const value = column?.onEnterPrompt;
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

/** The current entry is unresolved when the persisted marker still matches its stage. */
export function hasUnresolvedEntry(task: Pick<Task, 'columnId' | 'instructionPending'> & Partial<Pick<Task, 'stageEntry' | 'scripted'>>, columnId: string = task.columnId): boolean {
  if (task.stageEntry !== undefined && task.scripted?.entryId === task.stageEntry.id) return false;
  return task.instructionPending?.columnId === columnId;
}

/**
 * A Coordination Plan holds this stage's entry: the card already sits in it, but its
 * instruction is delivered only when the plan releases it. The run action and the
 * automatic countdown must not offer or arm a delivery the host would refuse.
 */
export function entryHeldByPlan(task: Pick<Task, 'columnId'> & Partial<Pick<Task, 'heldEntry'>>, columnId: string = task.columnId): boolean {
  return task.heldEntry !== undefined && task.heldEntry.columnId === columnId;
}

let lastEnteredAt = 0;

/** Strictly increasing millisecond identity, even when two entries land in the same clock tick. */
export function nextEnteredAt(now: number = Date.now()): number {
  lastEnteredAt = Math.max(now, lastEnteredAt + 1);
  return lastEnteredAt;
}
