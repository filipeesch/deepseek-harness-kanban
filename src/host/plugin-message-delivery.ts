/** The resolved conversation a plugin-message delivery would land in. */
export interface PluginMessageTarget {
  /** Whether the resolved inbox already holds a message with this delivery identity. */
  pending(deliveryId: string): boolean;
}

/** One plugin message delivery carrying its stable identity. */
export interface PluginMessageEntry {
  readonly requestId: string;
  /** Revalidate entry authority after every asynchronous preparation read. */
  readonly assertCurrent?: () => void;
}

/** An entry that can compose its content again from live state once its authority is confirmed. */
export interface RefreshableEntry<D> extends PluginMessageEntry {
  readonly refresh?: () => D;
  /** Host policy awaited at the seam after resolve/dedupe and before the final check. */
  readonly verify?: () => Promise<void>;
}

/**
 * Which durable record counts as admission of one delivery identity. `insertion` also
 * accepts a spliced inbox insertion, so a canceled steering admission is never repeated;
 * `appended` requires the recorded user message, so an instruction the host consumed
 * without appending it stays eligible for the retry its destination entry owns.
 */
export type PluginMessageAdmission = 'insertion' | 'appended';

export interface PluginMessageDeliveryDeps<T extends PluginMessageTarget, D extends PluginMessageEntry> {
  /** Durable source kind this delivery writes and deduplicates. */
  readonly sourceKind: string;
  /** Which durable record counts as admission; omitted keeps `insertion`. */
  readonly admission?: PluginMessageAdmission;
  /**
   * Resolve the conversation before any dedupe read. A cold session is resumed
   * here, so the target reflects the inbox the host restored rather than the
   * live registry, which is empty for a conversation that was not attached.
   */
  resolve(sessionId: string): Promise<T>;
  /** The conversation's durable events, read only after the target resolves. */
  events(sessionId: string): Promise<readonly unknown[]>;
  /** Admit the delivery through the resolved target. */
  deliver(target: T, delivery: D): void | Promise<void>;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether one durable message record carries this producer identity. */
function messageMatches(message: unknown, sourceKind: string, requestId: string): boolean {
  if (!record(message)) return false;
  const source = record(message.source) ? message.source : undefined;
  return source?.kind === sourceKind && source.requestId === requestId;
}

/** Messages a durable inbox mutation inserted, including a later-canceled steering admission. */
function insertedMessages(event: Record<string, unknown>): readonly unknown[] {
  if (event.type !== 'agent/inbox/spliced') return [];
  const data = record(event.data) ? event.data : undefined;
  const inserted = data === undefined ? undefined : data.inserted;
  return Array.isArray(inserted) ? inserted : [];
}

/**
 * Every message a conversation's durable log records, in log order: the appended user
 * messages and the messages a durable inbox mutation inserted. Steering persists an
 * inbox insertion before any user/message event, and a canceled steering leaves only
 * that insertion, so both are durable admissions.
 */
function recordedMessages(events: readonly unknown[]): unknown[] {
  const messages: unknown[] = [];
  for (const event of events) {
    if (!record(event)) continue;
    if (event.type === 'user/message') messages.push(event.data);
    else messages.push(...insertedMessages(event));
  }
  return messages;
}

/**
 * The user messages a conversation's log appended: what the conversation was actually
 * shown. An inbox insertion is not one of them, because a cancel can undo it before it
 * is ever appended, so a decision about what a conversation has seen reads these.
 */
export function appendedMessages(events: readonly unknown[]): unknown[] {
  return events.flatMap(event => record(event) && event.type === 'user/message' ? [event.data] : []);
}

/** Whether the conversation's durable log already admits this delivery identity, across a restart. */
function alreadyRecorded(events: readonly unknown[], sourceKind: string, requestId: string, admission: PluginMessageAdmission): boolean {
  const messages = admission === 'appended' ? appendedMessages(events) : recordedMessages(events);
  return messages.some(message => messageMatches(message, sourceKind, requestId));
}

/**
 * Whether the conversation's durable log records this exact delivery identity,
 * either as an inbox insertion or as a displayed message. Restart recovery reads
 * this rule so it cannot mistake an unrelated prompt for the queued attempt.
 */
export function deliveryRecorded(events: readonly unknown[], sourceKind: string, requestId: string): boolean {
  return alreadyRecorded(events, sourceKind, requestId, 'insertion');
}

/**
 * The one delivery rule for a plugin-sourced message: at most once per conversation
 * and delivery identity. A concurrent call joins the delivery already in flight,
 * and a replayed delivery is skipped when the resolved inbox still holds it or when
 * the log already records it — the plugin-side counterpart of the request-id dedupe
 * the human-prompt path gets from the host. A failed delivery is not remembered, so
 * a later attempt can retry.
 */
export function createPluginMessageDelivery<T extends PluginMessageTarget, D extends RefreshableEntry<D>>(
  deps: PluginMessageDeliveryDeps<T, D>,
): (sessionId: string, delivery: D) => Promise<void> {
  const inFlight = new Map<string, Promise<void>>();
  // A successful delivery is remembered in-process until the durable log is
  // observable, so a same-process retry cannot steer the target twice. The log
  // check covers a restart, where this set is empty. A delivery whose admission is
  // the recorded user message cannot use this memory: the host may consume the
  // queued instruction without appending it, and the same identity must then be
  // admissible again. Its retry authority is the entry, not this set.
  const delivered = new Set<string>();
  const remembered = deps.admission !== 'appended';
  return (sessionId, delivery) => {
    const key = JSON.stringify([sessionId, delivery.requestId]);
    if (remembered && delivered.has(key)) return Promise.resolve();
    const active = inFlight.get(key);
    if (active !== undefined) return active;
    const done = (async () => {
      // Resolve first: only a resumed conversation can answer for the pending
      // input a restart left queued.
      const target = await deps.resolve(sessionId);
      if (target.pending(delivery.requestId)) return;
      if (alreadyRecorded(await deps.events(sessionId), deps.sourceKind, delivery.requestId, deps.admission ?? 'insertion')) return;
      // The awaited read may let a concurrent admission land; the target is
      // authoritative immediately before the synchronous delivery.
      if (target.pending(delivery.requestId)) return;
      // Host policy that must await runs here, after resolution and dedupe, so a
      // revoked scope or a moved binding cannot pass on an earlier snapshot.
      await delivery.verify?.();
      // The synchronous authority check runs after that await, against live facts.
      delivery.assertCurrent?.();
      // The content is composed again here, synchronously, so no await separates it from the enqueue.
      await deps.deliver(target, delivery.refresh?.() ?? delivery);
      if (!remembered) return;
      delivered.add(key);
      if (delivered.size > 1024) {
        const oldest = delivered.values().next().value;
        if (oldest !== undefined) delivered.delete(oldest);
      }
    })();
    inFlight.set(key, done);
    // Settle the map entry without turning the caller's copy into an unhandled rejection.
    void done.finally(() => { if (inFlight.get(key) === done) inFlight.delete(key); }).catch(() => undefined);
    return done;
  };
}
