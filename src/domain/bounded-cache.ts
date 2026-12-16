/**
 * A least-recently-used cache bounded by entry count and by total weight, so a caller that
 * keys it by large texts cannot grow it without limit. A value heavier than the weight bound
 * is returned by the caller without being stored.
 */
export class BoundedCache<K, V> {
  private readonly entries = new Map<K, { value: V; weight: number }>();
  private total = 0;

  constructor(private readonly maxEntries: number, private readonly maxWeight: number) {}

  get(key: K): V | undefined {
    const found = this.entries.get(key);
    if (found === undefined) return undefined;
    // Re-insert so the Map's iteration order stays least recently used first.
    this.entries.delete(key);
    this.entries.set(key, found);
    return found.value;
  }

  set(key: K, value: V, weight: number): void {
    const existing = this.entries.get(key);
    if (existing !== undefined) { this.total -= existing.weight; this.entries.delete(key); }
    if (weight > this.maxWeight) return;
    this.entries.set(key, { value, weight });
    this.total += weight;
    while (this.entries.size > this.maxEntries || this.total > this.maxWeight) {
      const oldest = this.entries.keys().next();
      if (oldest.done === true) break;
      this.total -= this.entries.get(oldest.value)!.weight;
      this.entries.delete(oldest.value);
    }
  }

  get size(): number { return this.entries.size; }
  get weight(): number { return this.total; }
  clear(): void { this.entries.clear(); this.total = 0; }
}
