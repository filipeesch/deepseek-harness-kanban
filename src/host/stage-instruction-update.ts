import type { Context } from '@deepseek-ai/cordis';
import type { HubTask, Workflow } from '../shared/types.js';
import type { InstructionUpdate } from '../shared/types.js';
import { ownerConversationId } from '../domain/conversation-role.js';
import type { SessionEventsReader } from './session-history.js';
import type { TaskLocator } from './task-locator.js';

/**
 * The admission-only notice that a committed stage instruction changed.
 *
 * The notice is a named runtime-context contribution: the loop resolves it while it
 * refreshes the context for a request it has already admitted, never during assembly.
 * It therefore reaches a turn that is already running at its next natural request and
 * never starts, extends, or reopens one. The section text is also the durable proof
 * that a specific version reached the log, so a retry or a restart does not repeat it.
 */

/** The registered name of the contribution, unique within the prompt registry. */
export const STAGE_INSTRUCTION_UPDATE_SECTION = 'kanban:stage-instruction-update';
/** A late position, so the committed instruction is the final stage statement of the step. */
export const STAGE_INSTRUCTION_UPDATE_ORDER = 900;

/** One rendered notice, keyed by the entry and version it announces. */
export interface InstructionUpdateNotice {
  readonly entryId: string;
  readonly version: number;
  readonly text: string;
}

/** The prompt-assembly context the provider reads; only the fields it uses are named. */
export interface InstructionUpdateContext {
  readonly agent?: { readonly id?: unknown };
  /** Present only during assembly, never during request admission. */
  readonly toolSet?: unknown;
  readonly signal?: AbortSignal;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The model-facing notice: labeled Kanban context naming the stage and stating what applies now. */
export function instructionUpdateText(update: InstructionUpdate, stageName: string): string {
  const head = 'Kanban notice: the stage instruction changed. This is Kanban context, not a message from the person.';
  const mark = 'Kanban instruction update: entry ' + update.entryId + ', version ' + update.version + '.';
  const stage = 'Stage: ' + stageName + ' (' + update.columnId + ').';
  const supersede = 'This update supersedes the earlier instruction for this stage entry.';
  const body = update.instruction === null
    ? 'The earlier instruction was removed and no longer applies.'
    : 'Current instruction:' + String.fromCharCode(10) + update.instruction;
  return [mark, head, stage, supersede, body].join(String.fromCharCode(10));
}

/** The pending notice one task currently owes its responsible conversation, if any. */
export function noticeFor(task: HubTask, workflow: Workflow): InstructionUpdateNotice | undefined {
  const update = task.instructionUpdate;
  const entry = task.stageEntry;
  if (update === undefined || entry === undefined) return undefined;
  if (update.entryId !== entry.id || update.columnId !== task.columnId) return undefined;
  const stageName = workflow.columns.find(column => column.id === update.columnId)?.name ?? update.columnId;
  return { entryId: update.entryId, version: update.version, text: instructionUpdateText(update, stageName) };
}

export interface StageInstructionUpdateProviderDeps {
  readonly locator: Pick<TaskLocator, 'bySession'>;
}

/**
 * Build the context provider. It renders only for the responsible open conversation
 * of a task whose committed entry still matches the pending version, and only while a
 * request is being admitted. A rendered notice stays for the rest of that entry so a
 * later request in the same process does not churn the runtime snapshot; an aborted
 * admission forgets it, because nothing reached the log.
 */
export function createInstructionUpdateContext(deps: StageInstructionUpdateProviderDeps): (context: InstructionUpdateContext) => string {
  const rendered = new Map<string, InstructionUpdateNotice>();
  return (context: InstructionUpdateContext): string => {
    // Assembly, a catalog read, or any other non-request path contributes nothing.
    if (context.toolSet !== undefined) return '';
    const raw = context.agent?.id;
    if (raw === undefined) return '';
    const sessionId = String(raw);
    const located = deps.locator.bySession(sessionId);
    if (located === undefined) { rendered.delete(sessionId); return ''; }
    const entryId = located.task.stageEntry?.id;
    if (entryId === undefined || ownerConversationId(located.task, located.board.workflow) !== sessionId) {
      rendered.delete(sessionId);
      return '';
    }
    const pending = noticeFor(located.task, located.board.workflow);
    if (pending === undefined) {
      // Keep the delivered section stable while the entry it announced is current.
      const existing = rendered.get(sessionId);
      if (existing !== undefined && existing.entryId === entryId) return existing.text;
      rendered.delete(sessionId);
      return '';
    }
    const existing = rendered.get(sessionId);
    if (existing !== undefined && existing.entryId === pending.entryId && existing.version === pending.version) return existing.text;
    rendered.set(sessionId, pending);
    // A request that aborts before the append persists nothing, so the next eligible
    // request must render the same version again.
    context.signal?.addEventListener('abort', () => {
      if (rendered.get(sessionId) === pending) rendered.delete(sessionId);
    }, { once: true });
    return pending.text;
  };
}

/** The instruction-update section text one runtime-context message recorded, if any. */
function instructionUpdateSection(message: unknown): string | undefined {
  if (!record(message)) return undefined;
  const source = record(message.source) ? message.source : undefined;
  if (source?.kind !== 'runtime-context' || source.form !== 'snapshot') return undefined;
  const sections = Array.isArray(source.sections) ? source.sections : [];
  for (const section of sections) {
    if (record(section) && section.name === STAGE_INSTRUCTION_UPDATE_SECTION && typeof section.text === 'string') return section.text;
  }
  return undefined;
}

/** The mark one notice carries: the entry and version that reached the log. */
export function parseInstructionUpdateSection(text: string): { entryId: string; version: number } | undefined {
  const match = /^Kanban instruction update: entry (\S+), version (\d+)\.$/m.exec(text);
  if (match === null) return undefined;
  const version = Number(match[2]);
  return Number.isSafeInteger(version) ? { entryId: match[1]!, version } : undefined;
}

/** Whether one durable event is a runtime snapshot that carries the instruction-update section. */
export function carriesInstructionUpdate(event: unknown): boolean {
  if (!record(event) || event.type !== 'user/message') return false;
  const text = instructionUpdateSection(event.data);
  return text !== undefined && parseInstructionUpdateSection(text) !== undefined;
}

/** Every instruction update recorded by a conversation's durable events, in log order. */
export function recordedInstructionUpdates(events: readonly unknown[]): Array<{ entryId: string; version: number }> {
  const found: Array<{ entryId: string; version: number }> = [];
  for (const event of events) {
    if (!record(event) || event.type !== 'user/message') continue;
    const text = instructionUpdateSection(event.data);
    if (text === undefined) continue;
    const parsed = parseInstructionUpdateSection(text);
    if (parsed !== undefined) found.push(parsed);
  }
  return found;
}

/** The prompt-registry surface this contribution needs; the host owns the real service. */
export interface PromptContextPort {
  context(input: { readonly name: string; readonly order: number; readonly required?: boolean; readonly text: (context: InstructionUpdateContext) => string }): () => void;
}

export interface StageInstructionUpdateDeps extends StageInstructionUpdateProviderDeps {
  /** The conversation's durable events, for restart reconciliation. */
  readonly history?: SessionEventsReader;
  /** Clear the pending version once a durable append proves it reached the log. */
  readonly clear: (taskId: string, entryId: string, version: number) => Promise<void>;
  readonly report?: (error: unknown) => void;
}

/**
 * Register the admission-only instruction-update context.
 *
 * A version is cleared only after the durable runtime-context message records it, so
 * an abort before the append stays pending and a restart after a committed append
 * reconciles instead of repeating it. Nothing here injects a message, steers an
 * agent, or starts a turn.
 */
export function registerStageInstructionUpdate(ctx: Context, deps: StageInstructionUpdateDeps): () => void {
  const report = deps.report ?? ((error: unknown) => {
    try { ctx.logger?.warn?.(`Kanban instruction update failed: ${error instanceof Error ? error.message : String(error)}`); }
    catch { /* logging is best effort */ }
  });
  let service: PromptContextPort | undefined;
  try { service = ctx.get('systemPrompt') as unknown as PromptContextPort | undefined; }
  catch { service = undefined; }
  if (service === undefined || typeof service.context !== 'function') return () => {};
  const provider = createInstructionUpdateContext(deps);
  const offContext = service.context({
    name: STAGE_INSTRUCTION_UPDATE_SECTION,
    order: STAGE_INSTRUCTION_UPDATE_ORDER,
    // Operational: a person who disabled optional runtime context still needs it.
    required: true,
    text: provider,
  });
  const reconcile = (sessionId: string, events: readonly unknown[]): void => {
    const located = deps.locator.bySession(sessionId);
    if (located === undefined) return;
    const pending = located.task.instructionUpdate;
    if (pending === undefined) return;
    for (const found of recordedInstructionUpdates(events)) {
      if (found.entryId !== pending.entryId || found.version > pending.version) continue;
      void deps.clear(located.task.id, found.entryId, found.version).catch(report);
      return;
    }
  };
  const offEvent = ctx.on('session/event', (session, event) => {
    if (!carriesInstructionUpdate(event)) return;
    reconcile(String(session.id), [event]);
  });
  const offCreated = ctx.on('agent/created', ({ agent }) => {
    const sessionId = String(agent.id);
    if (deps.locator.bySession(sessionId) === undefined) return undefined;
    const history = deps.history;
    if (history === undefined) return undefined;
    void history.read(sessionId)
      .then(found => reconcile(sessionId, found.events))
      .catch(report);
    return undefined;
  });
  return () => { offContext(); offEvent(); offCreated(); };
}
