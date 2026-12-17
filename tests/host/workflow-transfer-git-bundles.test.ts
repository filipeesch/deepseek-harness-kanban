import { execFile } from 'node:child_process';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { branchNameProblem, exportBranch, isCommitId, restoreBranch, type ExportedBranch, type GitRunner } from '../../src/host/workflow-transfer/git-bundles.js';

const exec = promisify(execFile);
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };

function runnerIn(dir: string): GitRunner {
  return async args => {
    try { const { stdout, stderr } = await exec('git', args, { cwd: dir, env }); return { exitCode: 0, stdout, stderr }; }
    catch (error) { const failure = error as { code?: number; stdout?: string; stderr?: string }; return { exitCode: typeof failure.code === 'number' ? failure.code : 1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' }; }
  };
}
async function commit(run: GitRunner, dir: string, file: string, text: string): Promise<string> {
  await writeFile(path.join(dir, file), text);
  await run(['add', '-A']);
  await run(['commit', '-q', '-m', 'add ' + file]);
  return (await run(['rev-parse', 'HEAD'])).stdout.trim();
}

let root: string;
let source: string;
let target: string;
let sourceRun: GitRunner;
let targetRun: GitRunner;
let baseTip: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'transfer-git-'));
  source = path.join(root, 'source');
  target = path.join(root, 'target');
  await exec('git', ['init', '-q', '-b', 'main', source], { env });
  sourceRun = runnerIn(source);
  baseTip = await commit(sourceRun, source, 'a.txt', 'one');
  // The destination starts as a clone of the base, so it holds the base commit and nothing else.
  await exec('git', ['clone', '-q', source, target], { env });
  targetRun = runnerIn(target);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('branch bundles', () => {
  it('bundles only the commits beyond the base and restores the exact tip', async () => {
    await sourceRun(['checkout', '-q', '-b', 'feature']);
    await commit(sourceRun, source, 'b.txt', 'two');
    const tip = await commit(sourceRun, source, 'c.txt', 'three');
    const file = path.join(root, 'feature.bundle');
    const exported = await exportBranch({ run: sourceRun, branch: 'feature', defaultBranch: 'main', file });
    expect(exported).toMatchObject({ name: 'feature', tip, base: baseTip, bundled: true });
    expect((await stat(file)).size).toBeGreaterThan(0);
    const restored = await restoreBranch({ run: targetRun, branch: exported, file });
    expect(restored).toEqual({ status: 'created', name: 'feature', tip });
    expect((await targetRun(['rev-parse', 'refs/heads/feature'])).stdout.trim()).toBe(tip);
  });

  it('writes no bundle for a branch with no commit beyond the base', async () => {
    await sourceRun(['branch', 'same']);
    const file = path.join(root, 'same.bundle');
    const exported = await exportBranch({ run: sourceRun, branch: 'same', defaultBranch: 'main', file });
    expect(exported).toMatchObject({ bundled: false, tip: baseTip });
    await expect(stat(file)).rejects.toThrow();
    expect(await restoreBranch({ run: targetRun, branch: exported, file: null })).toEqual({ status: 'created', name: 'same', tip: baseTip });
  });

  it('reuses a branch that already sits at the exported commit', async () => {
    await sourceRun(['checkout', '-q', '-b', 'feature']);
    await commit(sourceRun, source, 'b.txt', 'two');
    const file = path.join(root, 'feature.bundle');
    const exported = await exportBranch({ run: sourceRun, branch: 'feature', defaultBranch: 'main', file });
    await restoreBranch({ run: targetRun, branch: exported, file });
    const again = await restoreBranch({ run: targetRun, branch: exported, file });
    expect(again.status).toBe('reused');
  });

  it('keeps a divergent branch untouched', async () => {
    await sourceRun(['checkout', '-q', '-b', 'feature']);
    await commit(sourceRun, source, 'b.txt', 'two');
    const file = path.join(root, 'feature.bundle');
    const exported = await exportBranch({ run: sourceRun, branch: 'feature', defaultBranch: 'main', file });
    await targetRun(['checkout', '-q', '-b', 'feature']);
    const other = await commit(targetRun, target, 'z.txt', 'zzz');
    const outcome = await restoreBranch({ run: targetRun, branch: exported, file });
    expect(outcome.status).toBe('kept');
    expect((await targetRun(['rev-parse', 'refs/heads/feature'])).stdout.trim()).toBe(other);
  });

  it('never lets the fetch move a branch that appeared after the check', async () => {
    await sourceRun(['checkout', '-q', '-b', 'feature']);
    await commit(sourceRun, source, 'b.txt', 'two');
    const file = path.join(root, 'feature.bundle');
    const exported = await exportBranch({ run: sourceRun, branch: 'feature', defaultBranch: 'main', file });
    // The branch does not exist when restoreBranch checks, and a competing one is created before it fetches.
    await targetRun(['checkout', '-q', '-b', 'feature']);
    const rival = await commit(targetRun, target, 'z.txt', 'zzz');
    await targetRun(['checkout', '-q', 'main']);
    await targetRun(['branch', '-D', 'feature']);
    let raced = false;
    const racing: GitRunner = async args => {
      if (args[0] === 'fetch' && !raced) {
        raced = true;
        await targetRun(['branch', 'feature', rival]);
      }
      return targetRun(args);
    };
    const outcome = await restoreBranch({ run: racing, branch: exported, file });
    expect(outcome.status).toBe('failed');
    expect((await targetRun(['rev-parse', 'refs/heads/feature'])).stdout.trim()).toBe(rival);
  });

  it('reports a missing base commit and creates nothing', async () => {
    await sourceRun(['checkout', '-q', '-b', 'feature']);
    await commit(sourceRun, source, 'b.txt', 'two');
    const file = path.join(root, 'feature.bundle');
    const exported = await exportBranch({ run: sourceRun, branch: 'feature', defaultBranch: 'main', file });
    // A repository that never saw the base cannot accept the thin bundle.
    const stranger = path.join(root, 'stranger');
    await exec('git', ['init', '-q', '-b', 'main', stranger], { env });
    const strangerRun = runnerIn(stranger);
    const outcome = await restoreBranch({ run: strangerRun, branch: exported, file });
    expect(outcome.status).toBe('failed');
    expect((await strangerRun(['branch', '--list', 'feature'])).stdout.trim()).toBe('');
  });

  it('writes a complete bundle when the default branch cannot be resolved', async () => {
    await sourceRun(['checkout', '-q', '-b', 'feature']);
    const tip = await commit(sourceRun, source, 'b.txt', 'two');
    const file = path.join(root, 'full.bundle');
    const exported = await exportBranch({ run: sourceRun, branch: 'feature', defaultBranch: 'does-not-exist', file });
    expect(exported).toMatchObject({ bundled: true, base: null, tip });
    const stranger = path.join(root, 'stranger');
    await exec('git', ['init', '-q', '-b', 'main', stranger], { env });
    expect((await restoreBranch({ run: runnerIn(stranger), branch: exported, file })).status).toBe('created');
  });

  it('fails the restore of an unbundled branch whose commit is absent', async () => {
    const exported: ExportedBranch = { name: 'ghost', tip: 'a'.repeat(40), base: 'a'.repeat(40), bundled: false };
    expect((await restoreBranch({ run: targetRun, branch: exported, file: null })).status).toBe('failed');
  });

  it('never hands an archive-controlled name or commit id to Git as an option or an expression', async () => {
    await sourceRun(['branch', 'precious']);
    const refs = async (): Promise<string> => (await targetRun(['for-each-ref', '--format=%(refname) %(objectname)'])).stdout;
    await targetRun(['branch', 'precious']);
    const before = await refs();
    const hostile: ExportedBranch[] = [
      { name: '-D', tip: 'precious', base: null, bundled: false },
      { name: '-D', tip: baseTip, base: null, bundled: false },
      { name: '--force', tip: baseTip, base: null, bundled: false },
      { name: '-m', tip: baseTip, base: null, bundled: false },
      { name: 'main', tip: 'precious', base: null, bundled: false },
      { name: 'ok', tip: 'HEAD', base: null, bundled: false },
      { name: 'ok', tip: 'refs/heads/precious', base: null, bundled: false },
      { name: 'ok', tip: baseTip + '; rm -rf /', base: null, bundled: false },
      { name: 'ok', tip: baseTip, base: 'precious', bundled: false },
      { name: 'a..b', tip: baseTip, base: null, bundled: false },
      { name: 'a b', tip: baseTip, base: null, bundled: false },
      { name: 'x@{1}', tip: baseTip, base: null, bundled: false },
      { name: 'ends.lock', tip: baseTip, base: null, bundled: false },
      { name: '/abs', tip: baseTip, base: null, bundled: false },
      { name: '', tip: baseTip, base: null, bundled: false },
      { name: 'x'.repeat(300), tip: baseTip, base: null, bundled: false },
    ];
    for (const branch of hostile) {
      const outcome = await restoreBranch({ run: targetRun, branch, file: null });
      expect(outcome.status, JSON.stringify(branch).slice(0, 80)).toBe('failed');
    }
    expect(await refs()).toBe(before);
  });

  it('creates an unbundled branch whose commit is already here with update-ref, so the name can never be read as an option', async () => {
    const outcome = await restoreBranch({ run: targetRun, branch: { name: 'feature/ok-1', tip: baseTip, base: baseTip, bundled: false }, file: null });
    expect(outcome).toEqual({ status: 'created', name: 'feature/ok-1', tip: baseTip });
    expect((await targetRun(['rev-parse', 'refs/heads/feature/ok-1'])).stdout.trim()).toBe(baseTip);
    expect((await targetRun(['config', '--get', 'branch.feature/ok-1.remote'])).exitCode).not.toBe(0);
  });

  it('does not move a branch that appears between the check and the update-ref', async () => {
    let raced = false;
    const racing: GitRunner = async args => {
      if (args[0] === 'update-ref' && !raced) { raced = true; await targetRun(['update-ref', 'refs/heads/contested', baseTip]); await targetRun(['commit', '-q', '--allow-empty', '-m', 'later']); await targetRun(['update-ref', 'refs/heads/contested', 'HEAD']); }
      return targetRun(args);
    };
    const tipBefore = (await targetRun(['rev-parse', 'HEAD'])).stdout.trim();
    const outcome = await restoreBranch({ run: racing, branch: { name: 'contested', tip: baseTip, base: baseTip, bundled: false }, file: null });
    expect(outcome.status).toBe('failed');
    expect((await targetRun(['rev-parse', 'refs/heads/contested'])).stdout.trim()).not.toBe(baseTip);
    void tipBefore;
  });

  it('refuses to export a branch that does not exist', async () => {
    await expect(exportBranch({ run: sourceRun, branch: 'nope', defaultBranch: 'main', file: path.join(root, 'x.bundle') })).rejects.toThrow('does not exist');
  });
});

describe('what may reach Git from an archive', () => {
  it('accepts ordinary branch names and commit ids', () => {
    for (const name of ['main', 'feature/x', 'exportar-todo-o-hub', 'fix_1.2', 'release/2026-12', 'a@b']) expect(branchNameProblem(name), name).toBeNull();
    for (const id of ['a'.repeat(40), 'f'.repeat(64), '0123456789abcdef'.repeat(2) + '01234567']) expect(isCommitId(id)).toBe(true);
  });

  it('refuses what Git would read as an option, an expression, or no name at all', () => {
    for (const name of ['HEAD', '-D', '--force', '-', 'a..b', 'a b', 'a\tb', 'a~1', 'a^', 'a:b', 'a?', 'a*', 'a[b', 'a\\b', '/a', 'a/', 'a//b', '.hidden', 'a/.b', 'a.', 'a.lock', 'a/b.lock', 'x@{1}', '@', '']) {
      expect(branchNameProblem(name), JSON.stringify(name)).not.toBeNull();
    }
    expect(branchNameProblem(undefined)).not.toBeNull();
    for (const id of ['', 'HEAD', 'main', 'abc', 'g'.repeat(40), 'a'.repeat(39), 'a'.repeat(65), 'A'.repeat(40), undefined, null, 5]) expect(isCommitId(id)).toBe(false);
  });
});
