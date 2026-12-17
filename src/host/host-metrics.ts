import { monitorEventLoopDelay } from 'node:perf_hooks';

/**
 * The plugin work kinds measured against the main-thread budget. `question-apply`,
 * `transcript-project`, `digest-project`, `transfer-export`, and `transfer-import` time one synchronous computation (for a transfer, one bounded slice of a session log); `snapshot`, `process-sweep`,
 * and `facts-read` are wall-clock durations of whole operations that await other work
 * (storage, child processes, host services), so their breaches include waiting time and
 * are not proof of main-thread blockage. Event-loop delay catches blocking.
 */
export const WORK_KINDS = ['question-apply', 'transcript-project', 'digest-project', 'transfer-export', 'transfer-import', 'snapshot', 'process-sweep', 'facts-read'] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

export const DEFAULT_WORK_BUDGET_MS = 50;
const DEFAULT_WORK_WINDOW_MS = 30_000;
const DEFAULT_WORK_CAPACITY = 256;
const DEFAULT_READ_LIMIT = 60;
const DEFAULT_RECOVERY_LIMIT = 2_000;
const DEFAULT_READ_WINDOW_MS = 60_000;
const DEFAULT_READ_KEYS = 512;

export interface WorkKindSummary {
  /** Samples recorded inside the recent window. */
  count: number;
  /** Duration of the most recently recorded sample, in milliseconds. */
  latestMs: number;
  /** Longest duration inside the recent window, in milliseconds. */
  maxMs: number;
  /** 95th percentile duration inside the recent window, in milliseconds. */
  p95Ms: number;
  /** Samples inside the recent window that exceeded the budget. */
  breaches: number;
}

export interface WorkMetricsSummary {
  windowMs: number;
  budgetMs: number;
  work: Record<WorkKind, WorkKindSummary>;
}

export interface WorkMetricsOptions {
  /** False disables sampling without changing any caller-visible output. */
  enabled?: boolean;
  /** Wall clock for window membership and samples, in milliseconds; defaults to performance.now. */
  now?: () => number;
  windowMs?: number;
  budgetMs?: number;
  capacity?: number;
}

function emptyKindSummary(): WorkKindSummary {
  return { count: 0, latestMs: 0, maxMs: 0, p95Ms: 0, breaches: 0 };
}

/**
 * Bounded in-memory rings of plugin work durations, one per kind. It performs no
 * I/O and copies no state; reading a summary scans at most the ring capacity.
 */
export class HostWorkMetrics {
  private readonly enabled: boolean;
  private readonly now: () => number;
  private readonly windowMs: number;
  private readonly budgetMs: number;
  private readonly capacity: number;
  private readonly samples = new Map<WorkKind, { points: Array<{ at: number; ms: number }>; next: number }>();

  constructor(options: WorkMetricsOptions = {}) {
    this.enabled = options.enabled ?? true;
    this.now = options.now ?? (() => performance.now());
    this.windowMs = options.windowMs ?? DEFAULT_WORK_WINDOW_MS;
    this.budgetMs = options.budgetMs ?? DEFAULT_WORK_BUDGET_MS;
    this.capacity = Math.max(1, Math.trunc(options.capacity ?? DEFAULT_WORK_CAPACITY));
    for (const kind of WORK_KINDS) this.samples.set(kind, { points: [], next: 0 });
  }

  get budget(): number { return this.budgetMs; }

  /** Record one duration for a kind. Disabled metrics keep no samples. */
  record(kind: WorkKind, durationMs: number): void {
    if (!this.enabled || !Number.isFinite(durationMs) || durationMs < 0) return;
    const ring = this.samples.get(kind);
    if (ring === undefined) return;
    const point = { at: this.now(), ms: durationMs };
    if (ring.points.length < this.capacity) ring.points.push(point);
    else {
      ring.points[ring.next] = point;
      ring.next = (ring.next + 1) % this.capacity;
    }
  }

  /** Measure one synchronous call and record its duration under its kind. */
  time<T>(kind: WorkKind, work: () => T): T {
    if (!this.enabled) return work();
    const startedAt = performance.now();
    try { return work(); }
    finally { this.record(kind, performance.now() - startedAt); }
  }

  /** Measure one awaited call and record its wall duration under its kind. */
  async timeAsync<T>(kind: WorkKind, work: () => Promise<T>): Promise<T> {
    if (!this.enabled) return work();
    const startedAt = performance.now();
    try { return await work(); }
    finally { this.record(kind, performance.now() - startedAt); }
  }

  summary(): WorkMetricsSummary {
    if (!this.enabled) {
      return { windowMs: this.windowMs, budgetMs: this.budgetMs, work: Object.fromEntries(WORK_KINDS.map(kind => [kind, emptyKindSummary()])) as Record<WorkKind, WorkKindSummary> };
    }
    const now = this.now();
    const cutoff = now - this.windowMs;
    const work = {} as Record<WorkKind, WorkKindSummary>;
    for (const kind of WORK_KINDS) {
      const ring = this.samples.get(kind)!;
      const recent: Array<{ at: number; ms: number }> = [];
      for (const point of ring.points) {
        if (point !== undefined && point.at >= cutoff && point.at <= now) recent.push(point);
      }
      if (recent.length === 0) { work[kind] = emptyKindSummary(); continue; }
      recent.sort((left, right) => left.at - right.at);
      const durations = recent.map(point => point.ms).sort((left, right) => left - right);
      const rank = Math.min(durations.length - 1, Math.ceil(0.95 * durations.length) - 1);
      work[kind] = {
        count: recent.length,
        latestMs: recent[recent.length - 1]!.ms,
        maxMs: durations[durations.length - 1]!,
        p95Ms: durations[Math.max(0, rank)]!,
        breaches: durations.filter(ms => ms > this.budgetMs).length,
      };
    }
    return { windowMs: this.windowMs, budgetMs: this.budgetMs, work };
  }
}

export interface ConversationReadSummary {
  windowMs: number;
  limit: number;
  /** Authorized reads in the recent window, keyed by caller conversation id. */
  callers: Record<string, number>;
  /** Authorized reads in the recent window, keyed by target conversation id. */
  targets: Record<string, number>;
}

export interface ConversationReadTrackerOptions {
  /** Whether counters are recorded and exposed; the sliding-window caps are always enforced. */
  enabled?: boolean;
  limit?: number;
  /** Cap on cap-exempt record-recovery reads per caller per window; defaults to 2,000. */
  recoveryLimit?: number;
  windowMs?: number;
  now?: () => number;
  /** Maximum distinct caller and target identities retained. */
  maxKeys?: number;
}

/**
 * Sliding-window cap and bounded counters for read_conversation. The cap is enforced
 * even while measurement is disabled; only the counters are gated. An admitted read
 * records both the caller and the target. Callers keep least-recently-used order, so
 * an active caller is retained over an idle one when the key budget is reached.
 */
export class ConversationReadTracker {
  private readonly enabled: boolean;
  private readonly limit: number;
  private readonly recoveryLimit: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly maxKeys: number;
  /** Page reads that count against each caller's sliding-window cap. */
  private readonly pageCalls = new Map<string, number[]>();
  /** Record-recovery reads bounded by the separate, much higher recovery cap. */
  private readonly recoveryCalls = new Map<string, number[]>();
  /** All reads (page and cap-exempt recovery) for the diagnostic counters. */
  private readonly callerReads = new Map<string, number[]>();
  private readonly targetReads = new Map<string, number[]>();

  constructor(options: ConversationReadTrackerOptions = {}) {
    this.enabled = options.enabled ?? true;
    this.limit = Math.max(1, Math.trunc(options.limit ?? DEFAULT_READ_LIMIT));
    this.recoveryLimit = Math.max(1, Math.trunc(options.recoveryLimit ?? DEFAULT_RECOVERY_LIMIT));
    this.windowMs = options.windowMs ?? DEFAULT_READ_WINDOW_MS;
    this.now = options.now ?? (() => Date.now());
    this.maxKeys = Math.max(1, Math.trunc(options.maxKeys ?? DEFAULT_READ_KEYS));
  }

  /** Decide one page read against the per-caller cap and, when admitted, count it. */
  allow(callerSessionId: string, targetSessionId: string): boolean {
    const now = this.now();
    const pages = this.recent(this.pageCalls, callerSessionId, now);
    if (pages.length >= this.limit) return false;
    pages.push(now);
    this.put(this.pageCalls, callerSessionId, pages);
    this.trim(this.pageCalls, now);
    if (this.enabled) this.count(now, callerSessionId, targetSessionId);
    return true;
  }

  /**
   * Decide one whole-record recovery read against the separate recovery cap. Recovery
   * reads do not consume the page-read allowance, but a looping caller is still bounded.
   */
  allowRecovery(callerSessionId: string, targetSessionId: string): boolean {
    const now = this.now();
    const recovery = this.recent(this.recoveryCalls, callerSessionId, now);
    if (recovery.length >= this.recoveryLimit) return false;
    recovery.push(now);
    this.put(this.recoveryCalls, callerSessionId, recovery);
    this.trim(this.recoveryCalls, now);
    if (this.enabled) this.count(now, callerSessionId, targetSessionId);
    return true;
  }

  summary(): ConversationReadSummary {
    if (!this.enabled) return { windowMs: this.windowMs, limit: this.limit, callers: {}, targets: {} };
    const now = this.now();
    const cutoff = now - this.windowMs;
    const counts = (map: Map<string, number[]>): Record<string, number> => {
      const result: Record<string, number> = {};
      for (const [key, timestamps] of map) {
        const recent = timestamps.filter(at => at >= cutoff && at <= now).length;
        if (recent > 0) result[key] = recent;
      }
      return result;
    };
    return { windowMs: this.windowMs, limit: this.limit, callers: counts(this.callerReads), targets: counts(this.targetReads) };
  }

  private count(now: number, callerSessionId: string, targetSessionId: string): void {
    const caller = this.recent(this.callerReads, callerSessionId, now);
    caller.push(now);
    this.put(this.callerReads, callerSessionId, caller);
    const target = this.recent(this.targetReads, targetSessionId, now);
    target.push(now);
    this.put(this.targetReads, targetSessionId, target);
    this.trim(this.callerReads, now);
    this.trim(this.targetReads, now);
  }

  private recent(map: Map<string, number[]>, key: string, now: number): number[] {
    const existing = map.get(key);
    if (existing === undefined) return [];
    const cutoff = now - this.windowMs;
    return existing.filter(at => at >= cutoff && at <= now);
  }

  /** Store one identity as most recently used. */
  private put(map: Map<string, number[]>, key: string, timestamps: number[]): void {
    map.delete(key);
    map.set(key, timestamps);
  }

  /** Drop keys with no timestamp in the window, then evict least recently used keys. */
  private trim(map: Map<string, number[]>, now: number): void {
    const cutoff = now - this.windowMs;
    for (const [key, timestamps] of map) {
      if (!timestamps.some(at => at >= cutoff && at <= now)) map.delete(key);
    }
    while (map.size > this.maxKeys) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) return;
      map.delete(oldest);
    }
  }
}

export interface EventLoopDelaySummary {
  /** 99th percentile event-loop delay over the recent reading window, in milliseconds. */
  p99Ms: number;
  /** Maximum event-loop delay over the recent reading window, in milliseconds. */
  maxMs: number;
}

export interface EventLoopDelayOptions {
  enabled?: boolean;
  /** Histogram resolution in milliseconds; defaults to 10. */
  resolutionMs?: number;
}

/** Bounded event-loop delay recorder; each summary reads and resets one window. */
export class EventLoopDelayRecorder {
  private histogram: ReturnType<typeof monitorEventLoopDelay> | undefined;

  constructor(options: EventLoopDelayOptions = {}) {
    if (options.enabled === false) return;
    const histogram = monitorEventLoopDelay({ resolution: options.resolutionMs ?? 10 });
    histogram.enable();
    this.histogram = histogram;
  }

  summary(): EventLoopDelaySummary {
    const histogram = this.histogram;
    if (histogram === undefined || histogram.count === 0) return { p99Ms: 0, maxMs: 0 };
    const p99Ms = histogram.percentile(99) / 1e6;
    const maxMs = histogram.max / 1e6;
    histogram.reset();
    return { p99Ms, maxMs };
  }

  dispose(): void {
    this.histogram?.disable();
    this.histogram = undefined;
  }
}

/** The diagnostic read exposed beside the snapshot metrics. */
export interface HostMetricsSummary {
  eventLoopDelay: EventLoopDelaySummary;
  work: WorkMetricsSummary;
  readConversation: ConversationReadSummary;
}