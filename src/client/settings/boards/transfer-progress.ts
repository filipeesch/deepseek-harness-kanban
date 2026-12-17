import { useEffect, useState } from 'react';
import type { ClientApi, TransferProgress } from '../../../shared/types.js';

/** How often the dialogs ask the host how far a long transfer is. */
export const TRANSFER_POLL_MS = 1000;

/** Fewer consecutive empty answers than this keep the poll alive: the host may not have registered the record yet. */
const MAX_EMPTY_POLLS = 120;

/** A phase after which the host reports nothing more. */
export function isTerminalProgress(progress: TransferProgress | null): boolean {
  return progress !== null && (progress.phase === 'finished' || progress.phase === 'failed');
}

/** The fraction of a transfer that is done, between 0 and 1, or null while its size is unknown. */
export function progressFraction(progress: { done: number; total: number }): number | null {
  if (!(progress.total > 0)) return null;
  return Math.min(1, Math.max(0, progress.done / progress.total));
}

/**
 * Follow one transfer by polling the host for its progress record.
 *
 * Polling starts when an identifier is given and stops at a terminal phase, when the
 * identifier changes, or when the component unmounts. A failed or empty poll is
 * retried a bounded number of times, because the answer is advisory: it never
 * decides whether the transfer itself succeeded.
 */
export function useTransferProgress(api: ClientApi | undefined, id: string | null, intervalMs: number = TRANSFER_POLL_MS): TransferProgress | null {
  const [progress, setProgress] = useState<TransferProgress | null>(null);
  useEffect(() => {
    setProgress(null);
    const read = api?.transferProgress;
    if (id === null || api === undefined || read === undefined) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let empty = 0;
    const tick = async (): Promise<void> => {
      let next: TransferProgress | null = null;
      try { next = await read.call(api, { id }); } catch { next = null; }
      if (stopped) return;
      if (next === null) empty += 1; else { empty = 0; setProgress(next); }
      if (isTerminalProgress(next) || empty >= MAX_EMPTY_POLLS) return;
      timer = setTimeout(() => { void tick(); }, intervalMs);
    };
    void tick();
    return () => { stopped = true; if (timer !== undefined) clearTimeout(timer); };
  }, [api, id, intervalMs]);
  return progress;
}
