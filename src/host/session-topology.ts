import { isAbsolute, relative, sep } from 'node:path';
import type { SessionDirectory } from '../shared/ports.js';

/** One listed session's candidate effective directories. */
export interface TopologySession {
  readonly sessionId: string;
  /**
   * Static candidate directories, already ordered after the live directory:
   * the listed projection, the listed cwd, and a native workspace that already
   * assigns the scanned checkout. A listed cwd can be stale.
   */
  readonly candidates: readonly string[];
  /**
   * The session's live effective directory, read at this session's ordered
   * decision boundary instead of being snapshotted with the scan. Absent for a
   * cold session, whose static listing is all the host offers.
   */
  readonly liveDirectory?: () => string | undefined;
}

export interface TopologyScanDependencies {
  /** Canonicalize one candidate directory; a throw keeps the peer fail-closed. */
  resolve(value: string): Promise<string>;

  /** The exact effective directory of one session the scan reports. */
  read(sessionId: string): Promise<string>;
}

function inside(root: string, path: string): boolean {
  const part = relative(root, path);
  return part === '' || (!isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep));
}

/**
 * The ownership scan behind a checkout sharing decision: which listed sessions
 * currently resolve inside one checkout.
 *
 * The scan is ordered and reads one path at a time, which is what makes it safe.
 * Every session is decided in the listed order, and its live directory is read at
 * that moment — after the previous session's exact read finished — so a peer whose
 * live directory moves into the checkout while an earlier read is in flight cannot
 * be excluded from a stale snapshot. A reported session then reads its exact
 * directory before the scan moves on, which is the same fresh check the removal
 * step always relied on.
 *
 * Resolve every candidate at its ordered decision point. A path can keep its
 * spelling while its destination changes during an awaited read, even between
 * two occurrences of the same candidate for one session.
 *
 * A candidate that cannot be resolved keeps its peer fail-closed: an unreadable
 * directory might still name this checkout, so the session is reported and its
 * exact directory read. Results keep the input order.
 */
export async function scanRelatedSessions(
  sessions: readonly TopologySession[],
  target: string,
  dependencies: TopologyScanDependencies,
): Promise<SessionDirectory[]> {
  /** Whether one session currently names the checkout, from its live read then its static candidates. */
  const names = async (session: TopologySession): Promise<boolean> => {
    const live = session.liveDirectory?.();
    if (live !== undefined) {
      const path = await dependencies.resolve(live).catch(() => null);
      // Fail closed: an unreadable peer stays a candidate, exactly as it always did.
      if (path === null) return true;
      if (inside(target, path)) return true;
    }
    for (const candidate of session.candidates) {
      const path = await dependencies.resolve(candidate).catch(() => null);
      if (path === null) return true;
      if (!inside(target, path)) continue;
      return true;
    }
    return false;
  };

  const related: SessionDirectory[] = [];
  for (const session of sessions) {
    if (!await names(session)) continue;
    related.push({ sessionId: session.sessionId, directory: await dependencies.read(session.sessionId) });
  }
  return related;
}