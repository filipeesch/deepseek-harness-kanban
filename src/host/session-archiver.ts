import { KanbanError } from '../shared/errors.js';
import type { SessionPort } from '../shared/ports.js';
import type { Task } from '../shared/types.js';
import type { DestructiveJournal } from './destructive-journal.js';

/** The archiver stopped because a conversation is still running; the operation waits. */
export class WaitingForIdle extends KanbanError {
  constructor() { super('SESSION_ACTIVE', 'Wait for the conversation and all owned activity before archiving it.'); }
}

export interface SessionArchiverDependencies {
  sessions: Pick<SessionPort, 'archive'>;
  journal: DestructiveJournal;
}

/**
 * Archives a task's conversations one at a time, recording each archived id
 * immediately so a restart never archives the same conversation twice.
 *
 * The native archive is the authoritative idleness gate: it asks the host and
 * refuses an active conversation with SESSION_ACTIVE. Reading the same verdict
 * immediately before it changed nothing and made every cold conversation pay for
 * the host read twice, so a running conversation is turned into a wait from the
 * refusal itself.
 */
export class SessionArchiver {
  constructor(private readonly dependencies: SessionArchiverDependencies) {}

  async archive(input: { task: Task; operationId: string }): Promise<'done'> {
    const { journal, sessions } = this.dependencies;
    // A resumed execution may only have archiving left; then it owns the phase now.
    // During an overlap the checkout step advances the phase when it finishes.
    if (journal.read().task.operation?.gitCompleted) {
      await journal.update(input.operationId, (_task, operation) => { operation.phase = 'archiving'; });
    }
    for (const sessionId of input.task.sessionIds) {
      const latest = journal.read().task.operation;
      if (!latest) throw new KanbanError('OPERATION_CHANGED', 'The deletion operation changed.');
      if (latest.archivedSessionIds.includes(sessionId)) continue;
      journal.assertOpen();
      try {
        // The adapter re-runs this guard after its awaited idleness read and before
        // the durable write, so an interrupted pass stops at that boundary too.
        await sessions.archive(sessionId, { beforeMutation: () => journal.assertOpen() });
      } catch (error) {
        if (error instanceof KanbanError && error.code === 'SESSION_ACTIVE') throw new WaitingForIdle();
        throw error;
      }
      await journal.update(input.operationId, (_task, operation) => { operation.archivedSessionIds.push(sessionId); });
    }
    return 'done';
  }
}