import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { scanRelatedSessions, type TopologySession } from '../../src/host/session-topology.js';

const TARGET = path.resolve('/repo/trees/card');
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

/** A real disposable directory tree for the filesystem cases. */
async function realTree(): Promise<{ root: string; target: string }> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'dsh-kanban-topology-')));
  roots.push(root);
  const target = path.join(root, 'tree');
  await mkdir(target);
  return { root, target };
}

/** One scan over a fake filesystem of canonical directories. */
function scanFixture(directories: Record<string, string | Error>) {
  const resolutions: string[] = [];
  const reads: string[] = [];
  let inFlight = 0;
  let peak = 0;
  const dependencies = {
    async resolve(value: string) {
      resolutions.push(value);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise<void>(resolve => setTimeout(resolve, 1));
      inFlight -= 1;
      const outcome = directories[value];
      if (outcome === undefined || outcome instanceof Error) throw outcome ?? new Error('ENOENT');
      return outcome;
    },
    async read(sessionId: string) {
      reads.push(sessionId);
      return path.join('/elsewhere', sessionId);
    },
  };
  return { dependencies, resolutions, reads, peak: () => peak };
}

function session(sessionId: string, candidates: string[], liveDirectory?: () => string | undefined): TopologySession {
  return { sessionId, candidates, ...(liveDirectory === undefined ? {} : { liveDirectory }) };
}

describe('scanRelatedSessions', () => {
  it('resolves a shared candidate again for the next session', async () => {
    const shared = path.join(TARGET, 'sub');
    const fixture = scanFixture({ [TARGET]: TARGET, [shared]: shared });
    const related = await scanRelatedSessions([
      session('a', [TARGET]),
      session('b', [TARGET]),
      session('c', [shared]),
    ], TARGET, fixture.dependencies);
    // Every session owns its own resolution: a stale outside result from an
    // earlier peer never authorizes excluding a later one.
    expect(fixture.resolutions).toEqual([TARGET, TARGET, shared]);
    // Matching never substitutes the verdict: the exact directory is still read.
    expect(related).toEqual([
      { sessionId: 'a', directory: path.join('/elsewhere', 'a') },
      { sessionId: 'b', directory: path.join('/elsewhere', 'b') },
      { sessionId: 'c', directory: path.join('/elsewhere', 'c') },
    ]);
    expect(fixture.reads).toEqual(['a', 'b', 'c']);
  });

  it('re-resolves a repeated candidate after an intervening candidate read', async () => {
    const { root, target } = await realTree();
    const shared = path.join(root, 'shared');
    const other = path.join(root, 'other');
    await mkdir(shared);
    await mkdir(other);
    const related = await scanRelatedSessions([session('foreign', [other, shared], () => shared)], target, {
      async resolve(value) {
        if (value === other) {
          await rm(shared, { recursive: true, force: true });
          await symlink(target, shared, 'dir');
        }
        return realpath(value);
      },
      async read() { return shared; },
    });
    expect(related).toEqual([{ sessionId: 'foreign', directory: shared }]);
  });

  it('does not report a session whose directories live outside the checkout', async () => {
    const outside = path.resolve('/repo/other');
    const fixture = scanFixture({ [outside]: outside });
    const related = await scanRelatedSessions([session('foreign', [outside])], TARGET, fixture.dependencies);
    expect(related).toEqual([]);
    expect(fixture.reads).toEqual([]);
  });

  it('keeps an unreadable static peer fail-closed and reports its recorded directory', async () => {
    const missing = path.join('/repo/unknown', 'gone');
    const fixture = scanFixture({ [missing]: new Error('ENOENT') });
    const related = await scanRelatedSessions([session('stale', [missing])], TARGET, fixture.dependencies);
    expect(related).toEqual([{ sessionId: 'stale', directory: path.join('/elsewhere', 'stale') }]);
    expect(fixture.reads).toEqual(['stale']);
  });

  it('reads a live directory at the decision boundary instead of snapshotting it', async () => {
    // The earlier session's exact read is held while the later peer moves into the
    // checkout; the scan must still report the peer because it decides in order.
    let live = false;
    let releaseEarlier!: () => void;
    const earlierRead = new Promise<void>(resolve => { releaseEarlier = resolve; });
    let startedEarlier!: () => void;
    const earlierStarted = new Promise<void>(resolve => { startedEarlier = resolve; });
    const outside = path.resolve('/repo/other');
    const fixture = scanFixture({ [TARGET]: TARGET, [outside]: outside });
    const dependencies = {
      ...fixture.dependencies,
      async read(sessionId: string) {
        if (sessionId === 'a') { startedEarlier(); await earlierRead; }
        return fixture.dependencies.read(sessionId);
      },
    };
    const scan = scanRelatedSessions([
      session('a', [], () => TARGET),
      session('foreign', [outside], () => live ? TARGET : outside),
    ], TARGET, dependencies);
    await earlierStarted;
    live = true;
    releaseEarlier();
    expect(await scan).toEqual([
      { sessionId: 'a', directory: path.join('/elsewhere', 'a') },
      { sessionId: 'foreign', directory: path.join('/elsewhere', 'foreign') },
    ]);
  });

  it('re-resolves a shared path for a later peer instead of reusing an outside result', async () => {
    const { root, target } = await realTree();
    const outside = path.join(root, 'outside');
    const shared = path.join(root, 'shared');
    await mkdir(outside);
    await mkdir(shared);
    let releaseEarlier!: () => void;
    const earlierHeld = new Promise<void>(resolve => { releaseEarlier = resolve; });
    let startedEarlier!: () => void;
    const earlierStarted = new Promise<void>(resolve => { startedEarlier = resolve; });
    const read = async (sessionId: string) => {
      if (sessionId === 'earlier') { startedEarlier(); await earlierHeld; }
      return target;
    };
    const scan = scanRelatedSessions([
      // The earlier peer resolves the shared path outside, then matches on the target.
      session('earlier', [shared, target]),
      // The later foreign peer names exactly the same shared path.
      session('foreign', [shared]),
    ], target, { resolve: value => realpath(value), read });
    await earlierStarted;
    // While the earlier peer's exact read is held, the shared directory stops
    // pointing outside and becomes a symlink into the checkout. Its spelling does
    // not change, so a cached outside result would hide the foreign peer.
    await rm(shared, { recursive: true, force: true });
    await symlink(target, shared, 'dir');
    releaseEarlier();
    expect((await scan).map(entry => entry.sessionId)).toEqual(['earlier', 'foreign']);
  });

  it('keeps the live directory ahead of the static candidates', async () => {
    const outside = path.resolve('/repo/other');
    const inside = path.join(TARGET, 'nested');
    const fixture = scanFixture({ [outside]: outside, [inside]: inside });
    const related = await scanRelatedSessions([session('moved', [outside, inside], () => TARGET)], TARGET, fixture.dependencies);
    expect(related).toEqual([{ sessionId: 'moved', directory: path.join('/elsewhere', 'moved') }]);
    expect(fixture.resolutions).toEqual([TARGET]);
  });

  it('keeps an unreadable live directory fail-closed', async () => {
    const missing = path.join('/repo/gone');
    const fixture = scanFixture({ [missing]: new Error('ENOENT') });
    const related = await scanRelatedSessions([session('stale', [], () => missing)], TARGET, fixture.dependencies);
    expect(related).toEqual([{ sessionId: 'stale', directory: path.join('/elsewhere', 'stale') }]);
  });

  it('treats a session without candidates and without a live directory as unrelated', async () => {
    const fixture = scanFixture({});
    expect(await scanRelatedSessions([session('empty', [])], TARGET, fixture.dependencies)).toEqual([]);
    expect(fixture.resolutions).toEqual([]);
  });

  it('reads one path at a time, in the listed decision order', async () => {
    const directories: Record<string, string> = {};
    const sessions: TopologySession[] = [];
    for (let index = 0; index < 24; index += 1) {
      const directory = path.join('/repo/unrelated', String(index));
      directories[directory] = directory;
      sessions.push(session('s' + index, [directory]));
    }
    const fixture = scanFixture(directories);
    expect(await scanRelatedSessions(sessions, TARGET, fixture.dependencies)).toEqual([]);
    // Serial by construction: one read in flight, and the listed order is the read order.
    expect(fixture.peak()).toBe(1);
    expect(fixture.resolutions).toEqual(Object.keys(directories));
  });

  it('keeps the listed input order when results interleave', async () => {
    const first = path.join(TARGET, 'one');
    const second = path.join(TARGET, 'two');
    const outside = path.resolve('/repo/far');
    const fixture = scanFixture({ [first]: first, [outside]: outside, [second]: second });
    const related = await scanRelatedSessions([
      session('outside', [outside]),
      session('one', [first]),
      session('two', [second]),
    ], TARGET, fixture.dependencies);
    expect(related.map(entry => entry.sessionId)).toEqual(['one', 'two']);
    expect(fixture.reads).toEqual(['one', 'two']);
  });
});
