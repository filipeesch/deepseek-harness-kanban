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
  readonly locator: Pick<TaskLocator, 'viewBySession'>;
}

/** One in-process publication: the notice and the admission signal that received it. */
interface PublishedNotice {
  readonly notice: InstructionUpdateNotice;
  /** True once the native append carried this exact version. */
  readonly observed: boolean;
}

export interface InstructionUpdateProvider {
  /** The admission-only section text for the current request, or an empty string. */
  readonly text: (context: InstructionUpdateContext) => string;
  /** Stop suppressing a version, so the next eligible request renders it again. */
  forget(sessionId: string): void;
  /** Whether this process already published some version for the conversation. */
  published(sessionId: string): PublishedNotice | undefined;
  /** Mark the exact version observed on a durable append; later requests do not reprint it. */
  observe(sessionId: string, entryId: string, version: number): void;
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
  // The provider renders until the native append is observed; the append event, not the
  // turn-shared abort signal, is the one-shot boundary.
  const text = (context: InstructionUpdateContext): string => {
    // Assembly, a catalog read, or any other non-request path contributes nothing.
    if (context.toolSet !== undefined) return '';
    const raw = context.agent?.id;
    if (raw === undefined) return '';
    const sessionId = String(raw);
    const located = deps.locator.viewBySession(sessionId);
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
    // Only the append for this exact version suppresses a later render. A retry before
    // the append sees the text again, and an aborted request persisted nothing.
    if (existing !== undefined && existing.observed && existing.notice.entryId === pending.entryId && existing.notice.version === pending.version) return '';
    rendered.set(sessionId, { notice: pending, observed: false });
    return pending.text;
  };
  return {
    text,
    forget: sessionId => rendered.delete(sessionId),
    published: sessionId => rendered.get(sessionId),
    observe: (sessionId, entryId, version) => {
      const existing = rendered.get(sessionId);
      if (existing !== undefined && existing.notice.entryId === entryId && existing.notice.version === version) {
        rendered.set(sessionId, { notice: existing.notice, observed: true });
        return;
      }
      // A resumed lifecycle observes persistence before it renders, so the marker may
      // have no prior publication to update.
      rendered.set(sessionId, { notice: { entryId, version, text: '' }, observed: true });
    },
  };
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
  /** The persisted log, the only proof that a notice reached the transcript. */
  readonly durableEvents?: SessionEventsReader;
  /** The native durability barrier; a successful flush makes the append durable. */
  readonly flush?: (sessionId: string) => Promise<boolean>;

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
  const reader = deps.durableEvents;
  const exactRecorded = (events: readonly unknown[], pending: { entryId: string; version: number }): boolean =>
    recordedInstructionUpdates(events).some(found => found.entryId === pending.entryId && found.version === pending.version);
  // A clear needs the native durability barrier and the persisted log, never the live
  // observer, which prefers memory. A failed or absent checkpoint keeps the version
  // pending while the observed append keeps the live lifecycle from repeating it.
  const reconcile = async (sessionId: string): Promise<void> => {
    const located = deps.locator.viewBySession(sessionId);
    if (located === undefined) return;
    const pending = located.task.instructionUpdate;
    if (pending === undefined) { provider.forget(sessionId); return; }
    // A positive native checkpoint is required: a persistence read can observe an
    // append that no flush has made durable yet.
    if (deps.flush === undefined) return;
    let flushed = false;
    try { flushed = await deps.flush(sessionId); }
    catch (error) { report(error); return; }
    if (!flushed) return;
    if (reader === undefined) return;
    let events: readonly unknown[];
    try { events = (await reader.read(sessionId)).events; }
    catch (error) { report(error); return; }
    if (!exactRecorded(events, pending)) return;
    // Views are stale across an await: re-read the stored task before acknowledging.
    const latest = deps.locator.viewBySession(sessionId);
    const current = latest?.task.instructionUpdate;
    if (latest === undefined || current?.entryId !== pending.entryId || current.version !== pending.version) return;
    await deps.clear(latest.task.id, pending.entryId, pending.version).catch(report);
  };
  const offEvent = ctx.on('session/event', (session, event) => {
    if (!record(event)) return;
    const sessionId = String(session.id);
    if (event.type === 'user/message') {
      const text = instructionUpdateSection(event.data);
      const parsed = text === undefined ? undefined : parseInstructionUpdateSection(text);
      // The append is the one-shot boundary in the live lifecycle; the Hub version is
      // acknowledged only by the durable checkpoint below.
      if (parsed !== undefined) provider.observe(sessionId, parsed.entryId, parsed.version);
      return;
    }
    // The turn boundary is the first point where the checkpoint can be awaited.
    if (event.type === 'turn/end') void reconcile(sessionId).catch(report);
  });
  const offCreated = ctx.on('agent/created', async ({ agent, source }) => {
    const sessionId = String(agent.id);
    // A replacement lifecycle must not inherit suppression from an unflushed append.
    provider.forget(sessionId);
    if (source !== 'resume' && source !== 'compact') return undefined;
    const located = deps.locator.viewBySession(sessionId);
    if (located === undefined) return undefined;
    const pending = located.task.instructionUpdate;
    if (pending === undefined) return undefined;
    if (reader === undefined) return undefined;
    // The host's serial creation boundary awaits this listener before releasing queued
    // work. Reconcile restored persisted evidence here, and never a live snapshot.
    let events: readonly unknown[];
    try { events = (await reader.read(sessionId)).events; }
    catch { return undefined; }
    if (!exactRecorded(events, pending)) return undefined;
    provider.observe(sessionId, pending.entryId, pending.version);
    // Views are stale across an await: re-read the stored task before acknowledging.
    const latest = deps.locator.viewBySession(sessionId);
    const current = latest?.task.instructionUpdate;
    if (latest === undefined || current?.entryId !== pending.entryId || current.version !== pending.version) return undefined;
    await deps.clear(latest.task.id, pending.entryId, pending.version).catch(report);
    return undefined;
  });
  const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
    provider.forget(String(agent.id));
  });
  return () => { offContext(); offEvent(); offCreated(); offDisposed(); };
}
