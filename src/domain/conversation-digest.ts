/**
 * A bounded, read-only metadata digest of one conversation log.
 *
 * The fold never reads a tool result: it switches only on event type and looks at
 * call names, call arguments for substring counts and declared routes, and the
 * visible text of human messages. Unknown or malformed events are skipped.
 */

/** The most literal substrings one digest counts. */
export const MAX_DIGEST_MATCHES = 8;
/** The largest leading excerpt carried for one human message. */
export const DIGEST_EXCERPT_CHARACTERS = 200;
/** The most characters carried from one declared route reason. */
export const DIGEST_ROUTE_REASON_CHARACTERS = 200;
/** The default turn cap a tool applies; the fold itself keeps every turn unless asked. */
export const DEFAULT_DIGEST_TURNS = 50;
/** The rendered ceiling shared with the conversation read. */
export const DIGEST_RENDER_BUDGET = 7600;

/** Fixed pre-measurement caps so the fold and its clip stay linear in the event count. */
const MAX_DIGEST_TURNS = 200;
const MAX_DIGEST_HUMAN_MESSAGES = 50;
const MAX_DIGEST_ROUTES = 50;
const MAX_DIGEST_MODELS = 20;
const MAX_DIGEST_CALL_NAMES = 100;
/** The shortest an excerpt is shortened to before human messages are dropped. */
const MIN_DIGEST_EXCERPT = 40;

const NEWLINE = String.fromCharCode(10);

/** Shell tools whose raw command field a substring count inspects. */
const SHELL_CALLS = new Set(['bash', 'pwsh', 'shell']);

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function visibleText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (record(block) && block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
  }
  return parts.join(NEWLINE + NEWLINE).trim();
}

function argumentText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  try { return JSON.stringify(value); } catch { return ''; }
}

function argumentRecord(value: unknown): Record<string, unknown> | undefined {
  if (record(value)) return value;
  if (typeof value !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return record(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A cancellation, including a crash-closed interrupted turn, is aborted; every
 * other non-completed ending (blocked, max-tokens, forked, error) is an error.
 */
function outcomeOf(kind: string | undefined): 'completed' | 'aborted' | 'error' | null {
  if (kind === 'completed') return 'completed';
  if (kind === 'aborted' || kind === 'interrupted') return 'aborted';
  return kind === undefined ? null : 'error';
}

/** The raw command string of one shell call, never a serialized JSON argument blob. */
function shellCommandText(name: string, args: string): string | undefined {
  if (!SHELL_CALLS.has(name)) return undefined;
  const parsed = argumentRecord(args);
  if (parsed === undefined) return undefined;
  if (typeof parsed.command === 'string') return parsed.command;
  if (typeof parsed.cmd === 'string') return parsed.cmd;
  return undefined;
}

export interface ConversationDigestWindow {
  /** Inclusive lower bound in Unix epoch milliseconds. */
  readonly from?: number;
  /** Inclusive upper bound in Unix epoch milliseconds. */
  readonly to?: number;
}

export interface ConversationDigestOptions {
  readonly window?: ConversationDigestWindow;
  /** Up to eight literal substrings counted over shell and code-execution arguments. */
  readonly matches?: readonly string[];
  /** How many of the newest turns to list; the rest are counted as omitted. */
  readonly maxTurns?: number;
  /** Rendered character ceiling; defaults to DIGEST_RENDER_BUDGET. */
  readonly renderBudget?: number;
}

export interface DigestTurn {
  readonly turn: number;
  readonly start: number | null;
  readonly end: number | null;
  readonly durationMs: number | null;
  readonly outcome: 'completed' | 'aborted' | 'error' | null;
}

/** Counts of every turn in the window, kept even when the turn list is clipped. */
export interface DigestTurnOutcomes {
  readonly completed: number;
  readonly aborted: number;
  readonly error: number;
  readonly unknown: number;
}

export interface DigestModel {
  readonly provider: string;
  readonly model: string;
  readonly reasoningEffort?: string;
}

export interface DigestHumanMessage {
  readonly time: number | null;
  readonly excerpt: string;
}

export interface DigestRoute {
  readonly destination: string | null;
  readonly reason: string | null;
}

export interface DigestMatch {
  readonly match: string;
  readonly count: number;
}

export interface ConversationDigest {
  readonly window: { readonly from: number | null; readonly to: number | null };
  readonly turns: readonly DigestTurn[];
  readonly turnsTotal: number;
  readonly turnsOmitted: number;
  readonly turnOutcomes: DigestTurnOutcomes;
  readonly turnsDurationMs: number;
  readonly models: readonly DigestModel[];
  readonly modelsTotal: number;
  readonly modelsOmitted: number;
  readonly humanMessages: readonly DigestHumanMessage[];
  readonly humanMessagesTotal: number;
  readonly humanMessagesOmitted: number;
  readonly calls: Readonly<Record<string, number>>;
  readonly callsTotal: number;
  readonly callsOmitted: number;
  readonly routes: readonly DigestRoute[];
  readonly routesTotal: number;
  readonly routesOmitted: number;
  readonly matches: readonly DigestMatch[];
  readonly matchesTotal: number;
  readonly matchesOmitted: number;
  readonly compactions: number;
  readonly agentCatalogs: number;
  readonly taskMessagesSent: number;
}

interface MutableTurn { turn: number; start: number | null; end: number | null; outcome: 'completed' | 'aborted' | 'error' | null }
interface CalledTool { name: string; args: string }

function renderedLength(value: unknown): number {
  return JSON.stringify(value, null, 2).length;
}

function boundNewest<T>(items: readonly T[], cap: number): { items: T[]; dropped: number } {
  if (items.length <= cap) return { items: [...items], dropped: 0 };
  return { items: items.slice(items.length - cap), dropped: items.length - cap };
}

/**
 * Clip one digest to a rendered-character budget in linear time.
 *
 * Every section is first bounded to a fixed cap, so the amount of rendered text
 * and the number of clipping steps do not grow with the event count. Clipping
 * shortens excerpts, then drops the OLDEST turns, then the oldest human messages
 * and routes, and only then the remaining sections; the newest human messages
 * and routes are kept as long as possible. Each dropped entry increments its
 * section's omission count.
 */
export function clipConversationDigest(
  digest: ConversationDigest,
  budget: number = DIGEST_RENDER_BUDGET,
  measure: (value: ConversationDigest) => number = renderedLength,
): ConversationDigest {
  let turns = [...digest.turns];
  let turnsOmitted = digest.turnsOmitted;
  let models = [...digest.models];
  let modelsOmitted = digest.modelsOmitted;
  let humanMessages = [...digest.humanMessages];
  let humanMessagesOmitted = digest.humanMessagesOmitted;
  let routes = [...digest.routes];
  let routesOmitted = digest.routesOmitted;
  let calls = Object.entries(digest.calls);
  let callsOmitted = digest.callsOmitted;
  let matches = [...digest.matches];
  let matchesOmitted = digest.matchesOmitted;

  // Bound every section BEFORE measuring so direct callers stay linear too.
  {
    const bounded = boundNewest(turns, MAX_DIGEST_TURNS); turns = bounded.items; turnsOmitted += bounded.dropped;
    const boundedHumans = boundNewest(humanMessages, MAX_DIGEST_HUMAN_MESSAGES); humanMessages = boundedHumans.items; humanMessagesOmitted += boundedHumans.dropped;
    const boundedRoutes = boundNewest(routes, MAX_DIGEST_ROUTES); routes = boundedRoutes.items; routesOmitted += boundedRoutes.dropped;
    const boundedModels = boundNewest(models, MAX_DIGEST_MODELS); models = boundedModels.items; modelsOmitted += boundedModels.dropped;
    if (calls.length > MAX_DIGEST_CALL_NAMES) { callsOmitted += calls.length - MAX_DIGEST_CALL_NAMES; calls = calls.slice(0, MAX_DIGEST_CALL_NAMES); }
    if (matches.length > MAX_DIGEST_MATCHES) { matchesOmitted += matches.length - MAX_DIGEST_MATCHES; matches = matches.slice(0, MAX_DIGEST_MATCHES); }
  }

  const build = (): ConversationDigest => ({
    ...digest,
    turns, turnsOmitted,
    models, modelsOmitted,
    humanMessages, humanMessagesOmitted,
    calls: Object.fromEntries(calls), callsOmitted,
    routes, routesOmitted,
    matches, matchesOmitted,
  });
  const fits = (): boolean => measure(build()) <= budget;
  if (fits()) return build();

  // Keep human messages and shorten their excerpts before dropping any entry.
  const originalHumans = humanMessages;
  const maxExcerpt = originalHumans.reduce((max, message) => Math.max(max, message.excerpt.length), 0);
  if (originalHumans.length > 0 && maxExcerpt > MIN_DIGEST_EXCERPT) {
    let low = MIN_DIGEST_EXCERPT;
    let high = maxExcerpt;
    let best = -1;
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      humanMessages = originalHumans.map(message => message.excerpt.length <= mid ? message : { ...message, excerpt: message.excerpt.slice(0, mid) });
      if (fits()) { best = mid; low = mid + 1; } else high = mid - 1;
    }
    const target = best >= 0 ? best : MIN_DIGEST_EXCERPT;
    humanMessages = originalHumans.map(message => message.excerpt.length <= target ? message : { ...message, excerpt: message.excerpt.slice(0, target) });
    if (fits()) return build();
  }

  /** Keep the newest (or leading) entries by binary search over the bounded array. */
  const trimToFit = <T>(
    original: readonly T[],
    setItems: (value: T[]) => void,
    getOmitted: () => number,
    setOmitted: (value: number) => void,
    keepNewest: boolean,
  ): boolean => {
    if (original.length === 0) return false;
    let low = 0;
    let high = original.length;
    let best = -1;
    const slice = (count: number): T[] => count === 0 ? [] : keepNewest ? original.slice(original.length - count) : original.slice(0, count);
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      setItems(slice(mid));
      if (fits()) { best = mid; low = mid + 1; } else high = mid - 1;
    }
    if (best >= 0) {
      setItems(slice(best));
      setOmitted(getOmitted() + (original.length - best));
      return true;
    }
    setItems([]);
    setOmitted(getOmitted() + original.length);
    return false;
  };

  if (trimToFit(turns, value => { turns = value; }, () => turnsOmitted, value => { turnsOmitted = value; }, true)) return build();
  if (trimToFit(routes, value => { routes = value; }, () => routesOmitted, value => { routesOmitted = value; }, true)) return build();
  if (trimToFit(humanMessages, value => { humanMessages = value; }, () => humanMessagesOmitted, value => { humanMessagesOmitted = value; }, true)) return build();
  if (trimToFit(calls, value => { calls = value; }, () => callsOmitted, value => { callsOmitted = value; }, false)) return build();
  if (trimToFit(models, value => { models = value; }, () => modelsOmitted, value => { modelsOmitted = value; }, true)) return build();
  if (trimToFit(matches, value => { matches = value; }, () => matchesOmitted, value => { matchesOmitted = value; }, false)) return build();
  return build();
}

/**
 * Fold one conversation's committed events into a metadata digest.
 *
 * @param events - durable session events in log order; malformed entries are skipped.
 * @param options - optional time window, literal match strings, turn cap, and render budget.
 * @returns counts and metadata only; no tool result, command text, or hidden message.
 */
export function foldConversationDigest(events: readonly unknown[], options: ConversationDigestOptions = {}): ConversationDigest {
  const from = options.window?.from;
  const to = options.window?.to;
  const matches = (options.matches ?? []).slice(0, MAX_DIGEST_MATCHES);
  const matchCounts = matches.map(() => 0);
  const turns = new Map<number, MutableTurn>();
  const models = new Map<string, DigestModel>();
  const seenHumans = new Set<string>();
  const recentHumans: Array<{ time: number | null; text: string }> = [];
  let humanCursor = 0;
  let humanTotal = 0;
  const outerCalls = new Map<string, CalledTool>();
  const nestedCalls = new Map<string, CalledTool>();
  const compactionIds = new Set<string>();
  const compactionEventsWithoutId = new Set<number>();
  const recentRoutes: DigestRoute[] = [];
  let routeCursor = 0;
  let routesTotal = 0;
  let agentCatalogs = 0;
  for (const raw of events) {
    if (!record(raw) || typeof raw.type !== 'string' || typeof raw.seq !== 'number' || !record(raw.data)) continue;
    const type = raw.type;
    const data = raw.data;
    const time = typeof raw.time === 'number' && Number.isFinite(raw.time) ? raw.time : undefined;
    if (from !== undefined || to !== undefined) {
      if (time === undefined) continue;
      if (from !== undefined && time < from) continue;
      if (to !== undefined && time > to) continue;
    }
    switch (type) {
      case 'turn/start': {
        if (typeof data.turn !== 'number') break;
        const current = turns.get(data.turn) ?? { turn: data.turn, start: null, end: null, outcome: null };
        current.start = time ?? current.start;
        turns.set(data.turn, current);
        break;
      }
      case 'turn/end': {
        if (typeof data.turn !== 'number') break;
        const current = turns.get(data.turn) ?? { turn: data.turn, start: null, end: null, outcome: null };
        current.end = time ?? current.end;
        const reason = record(data.reason) && typeof data.reason.kind === 'string' ? data.reason.kind : undefined;
        current.outcome = outcomeOf(reason);
        turns.set(data.turn, current);
        break;
      }
      case 'model/selection': {
        if (typeof data.provider !== 'string' || typeof data.model !== 'string') break;
        const effort = typeof data.reasoningEffort === 'string' ? data.reasoningEffort : undefined;
        const key = data.provider + '|' + data.model + '|' + (effort ?? '');
        if (!models.has(key)) models.set(key, { provider: data.provider, model: data.model, ...(effort === undefined ? {} : { reasoningEffort: effort }) });
        break;
      }
      case 'user/message': {
        const source = record(data.source) ? data.source : undefined;
        if (source?.kind !== 'user') break;
        const id = typeof data.id === 'string' && data.id.length > 0 ? data.id : 'seq:' + raw.seq;
        // Only admitted visible user messages count, never a queued or canceled inbox splice.
        if (seenHumans.has(id)) break;
        seenHumans.add(id);
        const text = visibleText(data.content);
        if (text.length === 0) break;
        humanTotal += 1;
        const message = { time: time ?? null, text };
        if (recentHumans.length < MAX_DIGEST_HUMAN_MESSAGES) recentHumans.push(message);
        else { recentHumans[humanCursor] = message; humanCursor = (humanCursor + 1) % MAX_DIGEST_HUMAN_MESSAGES; }
        break;
      }
      case 'tool/call': {
        if (typeof data.name !== 'string' || data.name.length === 0) break;
        const id = typeof data.callId === 'string' && data.callId.length > 0 ? data.callId : 'call:' + raw.seq;
        const keepArguments = data.name === 'set_next_transition' || (matches.length > 0 && SHELL_CALLS.has(data.name));
        outerCalls.set(id, { name: data.name, args: keepArguments ? argumentText(data.arguments) : '' });
        break;
      }
      case 'tool/ptc-dispatch-start':
      case 'tool/ptc-dispatch': {
        if (typeof data.name !== 'string' || data.name.length === 0) break;
        const id = typeof data.subCallId === 'string' && data.subCallId.length > 0 ? data.subCallId : 'ptc:' + raw.seq;
        const keepArguments = data.name === 'set_next_transition' || (matches.length > 0 && SHELL_CALLS.has(data.name));
        nestedCalls.set(id, { name: data.name, args: keepArguments ? argumentText(data.arguments) : '' });
        break;
      }
      case 'compaction/start':
      case 'compaction/summary':
      case 'compaction/end':
      case 'compaction/prune': {
        if (typeof data.compactionId === 'string' && data.compactionId.length > 0) compactionIds.add(data.compactionId);
        else compactionEventsWithoutId.add(raw.seq);
        break;
      }
      case 'subagent/catalog': {
        agentCatalogs += 1;
        break;
      }
      default: break;
    }
  }
  const callCounts = new Map<string, number>();
  const callLastSeen = new Map<string, number>();
  let callSequence = 0;
  let callsTotal = 0;
  const consumeCall = (call: CalledTool): void => {
    callsTotal += 1;
    callCounts.set(call.name, (callCounts.get(call.name) ?? 0) + 1);
    callSequence += 1;
    callLastSeen.set(call.name, callSequence);
    const command = shellCommandText(call.name, call.args);
    if (command !== undefined && matches.length > 0) {
      for (const [index, match] of matches.entries()) {
        if (match.length > 0 && command.includes(match)) matchCounts[index] = (matchCounts[index] ?? 0) + 1;
      }
    }
    if (call.name === 'set_next_transition') {
      const parsed = argumentRecord(call.args);
      const destination = parsed !== undefined
        ? typeof parsed.column_id === 'string' ? parsed.column_id
          : typeof parsed.destination === 'string' ? parsed.destination
            : typeof parsed.to === 'string' ? parsed.to : null
        : null;
      const reason = parsed !== undefined && typeof parsed.reason === 'string' ? parsed.reason.slice(0, DIGEST_ROUTE_REASON_CHARACTERS) : null;
      routesTotal += 1;
      const route = { destination, reason };
      if (recentRoutes.length < MAX_DIGEST_ROUTES) recentRoutes.push(route);
      else { recentRoutes[routeCursor] = route; routeCursor = (routeCursor + 1) % MAX_DIGEST_ROUTES; }
    }
  };
  for (const call of nestedCalls.values()) consumeCall(call);
  for (const [id, call] of outerCalls) if (!nestedCalls.has(id)) consumeCall(call);
  // Keep the newest tool names in a constant-size array, then sort only that subset.
  const keptCalls: Array<{ name: string; count: number; seen: number }> = [];
  for (const [name, count] of callCounts) {
    const entry = { name, count, seen: callLastSeen.get(name) ?? 0 };
    if (keptCalls.length < MAX_DIGEST_CALL_NAMES) {
      let index = 0;
      while (index < keptCalls.length && keptCalls[index]!.seen <= entry.seen) index += 1;
      keptCalls.splice(index, 0, entry);
    } else if (entry.seen > keptCalls[0]!.seen) {
      keptCalls.shift();
      let index = 0;
      while (index < keptCalls.length && keptCalls[index]!.seen <= entry.seen) index += 1;
      keptCalls.splice(index, 0, entry);
    }
  }
  keptCalls.sort((left, right) => right.count - left.count || left.name.localeCompare(right.name));
  const calls: Record<string, number> = {};
  for (const entry of keptCalls) calls[entry.name] = entry.count;
  const turnList: DigestTurn[] = [];
  const turnOutcomes = { completed: 0, aborted: 0, error: 0, unknown: 0 };
  let turnsDurationMs = 0;
  for (const turn of turns.values()) {
    const durationMs = turn.start !== null && turn.end !== null && turn.end >= turn.start ? turn.end - turn.start : null;
    if (durationMs !== null) turnsDurationMs += durationMs;
    if (turn.outcome === 'completed') turnOutcomes.completed += 1;
    else if (turn.outcome === 'aborted') turnOutcomes.aborted += 1;
    else if (turn.outcome === 'error') turnOutcomes.error += 1;
    else turnOutcomes.unknown += 1;
    turnList.push({
      turn: turn.turn,
      start: turn.start,
      end: turn.end,
      durationMs,
      outcome: turn.outcome,
    });
  }
  const maxTurns = options.maxTurns === undefined
    ? MAX_DIGEST_TURNS
    : Math.min(MAX_DIGEST_TURNS, Math.max(0, Math.trunc(options.maxTurns)));
  const selectedTurns = maxTurns >= turnList.length ? turnList : turnList.slice(turnList.length - maxTurns);
  const orderedHumans = recentHumans.length < MAX_DIGEST_HUMAN_MESSAGES ? recentHumans : [...recentHumans.slice(humanCursor), ...recentHumans.slice(0, humanCursor)];
  const humanList = orderedHumans.map(({ time, text }) => ({ time, excerpt: text.slice(0, DIGEST_EXCERPT_CHARACTERS) }));
  const modelsAll = [...models.values()];
  const shownModels = modelsAll.length > MAX_DIGEST_MODELS ? modelsAll.slice(modelsAll.length - MAX_DIGEST_MODELS) : modelsAll;
  const shownRoutes = recentRoutes.length < MAX_DIGEST_ROUTES ? recentRoutes : [...recentRoutes.slice(routeCursor), ...recentRoutes.slice(0, routeCursor)];
  const digest: ConversationDigest = {
    window: { from: from ?? null, to: to ?? null },
    turns: selectedTurns,
    turnsTotal: turnList.length,
    turnsOmitted: turnList.length - selectedTurns.length,
    turnOutcomes,
    turnsDurationMs,
    models: shownModels,
    modelsTotal: modelsAll.length,
    modelsOmitted: modelsAll.length - shownModels.length,
    humanMessages: humanList,
    humanMessagesTotal: humanTotal,
    humanMessagesOmitted: humanTotal - humanList.length,
    calls,
    callsTotal,
    callsOmitted: callCounts.size - keptCalls.length,
    routes: shownRoutes,
    routesTotal,
    routesOmitted: routesTotal - shownRoutes.length,
    matches: matches.map((match, index) => ({ match, count: matchCounts[index] ?? 0 })),
    matchesTotal: matches.length,
    matchesOmitted: 0,
    compactions: compactionIds.size + compactionEventsWithoutId.size,
    agentCatalogs,
    taskMessagesSent: callCounts.get('send_task_message') ?? 0,
  };
  return clipConversationDigest(digest, options.renderBudget ?? DIGEST_RENDER_BUDGET);
}
