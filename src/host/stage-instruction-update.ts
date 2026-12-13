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

/** One in-process publication: the notice and the admission signal that received it. */
interface PublishedNotice {
  readonly notice: InstructionUpdateNotice;
  readonly signal?: AbortSignal;
}

export interface InstructionUpdateProvider {
  /** The admission-only section text for the current request, or an empty string. */
  readonly text: (context: InstructionUpdateContext) => string;
  /** Stop suppressing a version, so the next eligible request renders it again. */
  forget(sessionId: string): void;
  /** Whether this process already published some version for the conversation. */
  published(sessionId: string): PublishedNotice | undefined;
}

/**
 * Build the context provider. It renders only for the responsible open conversation
 * of a task whose committed entry still matches the pending version, and only while a
 * request is being admitted. A version is published once per admitted request: a retry
 * of the same request (same signal) sees the text again, while a later request in the
 * same process contributes nothing, so an unrelated context refresh cannot republish
 * a notice. An aborted admission forgets it, because nothing reached the log.
 */
export function createInstructionUpdateProvider(deps: StageInstructionUpdateProviderDeps): InstructionUpdateProvider {
  const rendered = new Map<string, PublishedNotice>();
  const text = (context: InstructionUpdateContext): string => {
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
      // The pending version is durably acknowledged, so the notice is not reprinted on
      // an unrelated context refresh; the delivered text stays in the transcript.
      rendered.delete(sessionId);
      return '';
    }
    const existing = rendered.get(sessionId);
    if (existing !== undefined && existing.notice.entryId === pending.entryId && existing.notice.version === pending.version) {
      // The same admission retry gets the same text; a later request contributes nothing.
      if (existing.signal !== undefined && existing.signal === context.signal) return existing.notice.text;
      return '';
    }
    rendered.set(sessionId, { notice: pending, ...(context.signal === undefined ? {} : { signal: context.signal }) });
    // A request that aborts before the append persists nothing, so the next eligible
    // request must render the same version again.
    context.signal?.addEventListener('abort', () => {
      if (rendered.get(sessionId)?.notice === pending) rendered.delete(sessionId);
    }, { once: true });
    return pending.text;
  };
  return { text, forget: sessionId => rendered.delete(sessionId), published: sessionId => rendered.get(sessionId) };
}

/** Backward-compatible provider shape for callers that only need the section text. */
export function createInstructionUpdateContext(deps: StageInstructionUpdateProviderDeps): (context: InstructionUpdateContext) => string {
  return createInstructionUpdateProvider(deps).text;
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
  context(input: { readonly name: string; readonly order: number; readonly required?: boolean; readonly interpolate?: boolean; readonly text: (context: InstructionUpdateContext) => string }): () => void;
}

export interface StageInstructionUpdateDeps extends StageInstructionUpdateProviderDeps {
  /** The conversation's durable events, for restart reconciliation. */
  readonly history?: SessionEventsReader;
  /** The persisted log, the only proof that a notice reached the transcript. */
  readonly durableEvents?: SessionEventsReader;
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
  const provider = createInstructionUpdateProvider(deps);
  const offContext = service.context({
    name: STAGE_INSTRUCTION_UPDATE_SECTION,
    order: STAGE_INSTRUCTION_UPDATE_ORDER,
    // Operational: a person who disabled optional runtime context still needs it.
    required: true,
    // The notice is literal authored text; the registry must not template it.
    interpolate: false,
    text: provider.text,
  });
  const reader = deps.durableEvents ?? deps.history;
  // A clear needs proof in the persisted log, not an in-memory append: the checkpoint
  // may still be pending, or may have failed. The in-process publication suppresses a
  // duplicate meanwhile; when the proof never arrives the next request redelivers.
  const reconcile = async (sessionId: string): Promise<void> => {
    const located = deps.locator.bySession(sessionId);
    if (located === undefined) return;
    const pending = located.task.instructionUpdate;
    if (pending === undefined) { provider.forget(sessionId); return; }
    let recorded: Array<{ entryId: string; version: number }> = [];
    // A turn boundary can precede the checkpoint that makes the turn durable; retry a
    // few short intervals before concluding that nothing reached the persisted log.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      let events: readonly unknown[] | undefined;
      try { events = reader === undefined ? undefined : (await reader.read(sessionId)).events; }
      catch { events = undefined; }
      recorded = recordedInstructionUpdates(events ?? []).filter(found => found.entryId === pending.entryId);
      if (recorded.some(found => found.version >= pending.version)) break;
      if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 25));
    }
    const latest = recorded.reduce((max, found) => Math.max(max, found.version), 0);
    if (latest >= pending.version) {
      provider.forget(sessionId);
      await deps.clear(located.task.id, pending.entryId, pending.version).catch(report);
      return;
    }
    // A persistent failure must not silently acknowledge: the pending version stays and
    // the next eligible request renders it again.
    if (provider.published(sessionId) !== undefined) provider.forget(sessionId);
  };
  const schedule = (sessionId: string): void => {
    void reconcile(sessionId).catch(report);
  };
  const offEvent = ctx.on('session/event', (session, event) => {
    // The turn boundary follows the context append; it is the first point where a
    // durable read can prove delivery without observing every streaming event.
    if (!record(event) || event.type !== 'turn/end') return;
    schedule(String(session.id));
  });
  const offCreated = ctx.on('agent/created', ({ agent }) => {
    const sessionId = String(agent.id);
    if (deps.locator.bySession(sessionId) === undefined) return undefined;
    schedule(sessionId);
    return undefined;
  });
  return () => { offContext(); offEvent(); offCreated(); };
}
