/** Diagnostic summary of recent snapshot publications. */
export interface SnapshotMetricsSummary {
  /** Samples recorded inside the recent window. */
  count: number;
  /** Duration of the most recently recorded sample, in milliseconds. */
  latestMs: number;
  /** Longest duration inside the recent window, in milliseconds. */
  maxMs: number;
  /** 95th percentile duration inside the recent window, in milliseconds. */
  p95Ms: number;
  /** Samples per second across the elapsed span of retained samples, capped at the window. */
  perSecond: number;
}

export interface SnapshotMetricsOptions {
  /** False disables sampling without changing any caller-visible snapshot. */
  enabled?: boolean;
  /** Wall-clock source; injected by tests. */
  now?: () => number;
  /** Recent window in milliseconds; defaults to 30 seconds. */
  windowMs?: number;
  /** Ring capacity; defaults to 256 samples. */
  capacity?: number;
}

const DEFAULT_WINDOW_MS = 30_000;
const DEFAULT_CAPACITY = 256;

/**
 * Bounded in-memory ring of snapshot assembly durations. It performs no I/O and
 * copies no state; reading a summary scans at most the ring capacity.
 */
export class SnapshotMetrics {
  private readonly samples: Array<{ at: number; ms: number }> = [];
  private readonly enabled: boolean;
  private readonly now: () => number;
  private readonly windowMs: number;
  private readonly capacity: number;
  private next = 0;

  constructor(options: SnapshotMetricsOptions = {}) {
    this.enabled = options.enabled ?? true;
    this.now = options.now ?? (() => performance.now());
    this.windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
    this.capacity = options.capacity ?? DEFAULT_CAPACITY;
  }

  /** Record one snapshot assembly duration. Disabled metrics keep no samples. */
  record(durationMs: number): void {
    if (!this.enabled || !Number.isFinite(durationMs) || durationMs < 0) return;
    const sample = { at: this.now(), ms: durationMs };
    if (this.samples.length < this.capacity) this.samples.push(sample);
    else {
      this.samples[this.next] = sample;
      this.next = (this.next + 1) % this.capacity;
    }
  }

  /** Summary over samples inside the recent window. */
  summary(): SnapshotMetricsSummary {
    const now = this.now();
    const cutoff = now - this.windowMs;
    const recent: Array<{ at: number; ms: number }> = [];
    for (const sample of this.samples) {
      if (sample !== undefined && sample.at >= cutoff && sample.at <= now) recent.push(sample);
    }
    if (recent.length === 0) return { count: 0, latestMs: 0, maxMs: 0, p95Ms: 0, perSecond: 0 };
    recent.sort((left, right) => left.at - right.at);
    const durations = recent.map(sample => sample.ms).sort((left, right) => left - right);
    const latest = recent[recent.length - 1]!.ms;
    const max = durations[durations.length - 1]!;
    const rank = Math.min(durations.length - 1, Math.ceil(0.95 * durations.length) - 1);
    const p95 = durations[Math.max(0, rank)]!;
    // The first samples of a fresh window must not be reported against a full
    // 30-second span; divide by the elapsed span of the retained samples instead.
    const spanMs = Math.min(this.windowMs, now - recent[0]!.at);
    const perSecond = spanMs > 0 ? recent.length / (spanMs / 1000) : 0;
    return { count: recent.length, latestMs: latest, maxMs: max, p95Ms: p95, perSecond };
  }
}
