/**
 * Watch the local copies a Hub skill catalog reads, so a fresh native skill
 * request sees a local change without waiting for a conversation step.
 *
 * One watcher is kept per binding location, not per conversation. A local
 * write, a checkout the sharing schedule updated, and a Drive Local edit all
 * land as the same notification: invalidate the catalogs that read it. The
 * watcher never fetches, prepares, or repairs anything.
 *
 * @module
 */

import { watch, type FSWatcher } from 'node:fs';
import path from 'node:path';

/** How long changes are gathered before one catalog refresh. */
const SETTLE_MS = 100;

/** Watch and coalesce the local changes of the bindings a catalog reads. */
export class HubSkillWatchers {
  private readonly watched = new Map<string, { watcher: FSWatcher; timer?: NodeJS.Timeout }>();
  private disposed = false;

  constructor(
    private readonly onChange: () => void,
    private readonly report?: (error: unknown) => void,
  ) {}

  /**
   * Watch one binding's location. The team files directory may not exist yet,
   * so its parent — the bound folder or the managed checkout — is the stable
   * root, and creating the directory is itself a change worth observing.
   * @param localRoot - the local team files directory an observation read.
   */
  observe(localRoot: string | undefined): void {
    if (this.disposed || localRoot === undefined) return;
    const root = path.dirname(path.resolve(localRoot));
    if (this.watched.has(root)) return;
    let watcher: FSWatcher;
    try {
      watcher = watch(root, { recursive: true, persistent: false }, () => { this.settle(root); });
    } catch (error) {
      // A location that cannot be watched still gets step-boundary freshness;
      // watching is an accelerator, never the only correctness boundary.
      this.report?.(error);
      return;
    }
    watcher.on('error', error => {
      this.report?.(error);
      this.forget(root);
    });
    this.watched.set(root, { watcher });
  }

  /** Stop watching the binding locations that no longer serve a mounted provider. */
  prune(activeRoots: ReadonlySet<string>): void {
    for (const root of [...this.watched.keys()]) if (!activeRoots.has(root)) this.forget(root);
  }

  /** Close every watcher. */
  dispose(): void {
    this.disposed = true;
    for (const root of [...this.watched.keys()]) this.forget(root);
  }

  private settle(root: string): void {
    if (this.disposed) return;
    const entry = this.watched.get(root);
    if (entry === undefined) return;
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      if (this.disposed) return;
      try {
        this.onChange();
      } catch (error) {
        this.report?.(error);
      }
    }, SETTLE_MS);
    entry.timer.unref?.();
  }

  private forget(root: string): void {
    const entry = this.watched.get(root);
    if (entry === undefined) return;
    this.watched.delete(root);
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    try {
      entry.watcher.close();
    } catch (error) {
      this.report?.(error);
    }
  }
}
