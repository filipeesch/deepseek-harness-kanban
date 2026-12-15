import type { HubRepository } from '../../src/host/hub-repository.js';
import type { HubState } from '../../src/shared/types.js';

/** Deep-freeze a value graph so a write through a stored view throws in strict mode. */
export function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value as object)) return value;
  seen.add(value as object);
  for (const key of Object.keys(value as Record<string, unknown>)) deepFreeze((value as Record<string, unknown>)[key], seen);
  return Object.freeze(value);
}

/**
 * Freeze the repository's stored Hub state after load and after every commit.
 * Test-only: production never freezes stored state. The returned function stops
 * freezing future commits and leaves already-frozen values frozen.
 */
export function freezeStoredState(repository: HubRepository): () => void {
  const stored = (repository as unknown as { hubs: Map<string, HubState> }).hubs;
  const freeze = (): void => { for (const hub of stored.values()) deepFreeze(hub); };
  freeze();
  const unsubscribe = repository.subscribe(freeze);
  return () => { unsubscribe(); };
}

/** One recorded structuredClone call argument. */
export interface StructuredCloneCall { readonly value: unknown }

/** A structuredClone call counter installed as a global spy. */
export interface StructuredCloneCounter {
  readonly calls: readonly StructuredCloneCall[];
  count(): number;
  reset(): void;
  restore(): void;
}

/** Count every structuredClone call made while the counter is installed. */
export function countStructuredClones(): StructuredCloneCounter {
  const target = globalThis as unknown as { structuredClone: (...args: unknown[]) => unknown };
  const original = target.structuredClone;
  const calls: StructuredCloneCall[] = [];
  target.structuredClone = (value: unknown, ...rest: unknown[]) => {
    calls.push({ value });
    return original(value, ...rest);
  };
  return {
    get calls() { return calls; },
    count() { return calls.length; },
    reset() { calls.length = 0; },
    restore() {
      if (target.structuredClone !== original) target.structuredClone = original;
    },
  };
}

/** Whether a cloned value looks like a stored Hub record. */
export function isHubClone(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false;
  const candidate = value as { boards?: unknown; projects?: unknown; tasks?: unknown };
  return Array.isArray(candidate.boards) && Array.isArray(candidate.projects) && Array.isArray(candidate.tasks);
}
