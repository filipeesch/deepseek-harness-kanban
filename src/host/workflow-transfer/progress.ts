import type { TransferProgress } from '../../shared/types.js';

/**
 * Progress of the long transfers a person is waiting on.
 *
 * A download is a browser navigation, so the page cannot read the stream it saves;
 * it asks the host how far the export got instead. The registry is bounded in
 * count and age, copies nothing but small records, and never performs I/O.
 */

const MAX_RECORDS = 64;
const RETENTION_MS = 60 * 60 * 1000;

interface Entry { progress: TransferProgress; updatedAt: number }

export class TransferProgressRegistry {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Start or restart one record. */
  begin(id: string, phase: TransferProgress['phase'], total: number): void {
    this.entries.delete(id);
    this.entries.set(id, { progress: { phase, done: 0, total }, updatedAt: this.now() });
    this.prune();
  }

  /**
   * Record that work advanced. `done` never moves backwards, so a poll never sees a
   * counter fall; a larger total (entries discovered while reading) is accepted.
   */
  advance(id: string, patch: { phase?: TransferProgress['phase']; done?: number; total?: number; message?: string }): void {
    const entry = this.entries.get(id);
    if (entry === undefined) return;
    const done = Math.max(entry.progress.done, patch.done ?? entry.progress.done);
    const total = Math.max(done, patch.total ?? entry.progress.total);
    entry.progress = { phase: patch.phase ?? entry.progress.phase, done, total, ...(patch.message === undefined ? {} : { message: patch.message }) };
    entry.updatedAt = this.now();
  }

  finish(id: string, total?: number): void {
    const entry = this.entries.get(id);
    if (entry === undefined) return;
    const end = Math.max(total ?? entry.progress.total, entry.progress.done);
    entry.progress = { phase: 'finished', done: end, total: end };
    entry.updatedAt = this.now();
  }

  fail(id: string, message: string): void {
    const entry = this.entries.get(id);
    if (entry === undefined) return;
    entry.progress = { phase: 'failed', done: entry.progress.done, total: entry.progress.total, message };
    entry.updatedAt = this.now();
  }

  read(id: string): TransferProgress | null {
    const entry = this.entries.get(id);
    if (entry === undefined) return null;
    if (this.now() - entry.updatedAt > RETENTION_MS) { this.entries.delete(id); return null; }
    return { ...entry.progress };
  }

  private prune(): void {
    const limit = this.now() - RETENTION_MS;
    for (const [id, entry] of this.entries) if (entry.updatedAt < limit) this.entries.delete(id);
    while (this.entries.size > MAX_RECORDS) {
      const oldest = this.entries.keys().next();
      if (oldest.done === true) break;
      this.entries.delete(oldest.value);
    }
  }
}
