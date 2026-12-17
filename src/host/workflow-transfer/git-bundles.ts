import type { CommandResult } from '../../shared/ports.js';

/**
 * Branch transport for a task: one Git bundle per branch on export, and a
 * verified, never-overwriting restore on import.
 *
 * Every function takes a command runner instead of a repository handle, so the same
 * code runs through the host's confined Git executor in production and through a
 * plain process in tests. A bundle is written to a file by Git itself, because the
 * executor returns text and a bundle is large binary data.
 */

/** Run one Git command in the project's repository. A non-zero exit is returned, not thrown. */
export type GitRunner = (args: string[], options?: { signal?: AbortSignal }) => Promise<CommandResult>;

/** What the exporter records for one task branch. */
export interface ExportedBranch {
  readonly name: string;
  /** The commit the branch pointed at when it was exported. */
  readonly tip: string;
  /** The commit the bundle is relative to; null when the bundle is complete or absent. */
  readonly base: string | null;
  /** Whether a bundle file was written. A branch with no commit beyond its base needs none. */
  readonly bundled: boolean;
}

/** How one branch ended up in the destination repository. */
export type BranchRestore =
  | { readonly status: 'created' | 'reused'; readonly name: string; readonly tip: string }
  | { readonly status: 'kept'; readonly name: string; readonly reason: string }
  | { readonly status: 'failed'; readonly name: string; readonly reason: string };

const SHA = /^[0-9a-f]{40,64}$/;

/** Whether a value read from an archive can be a commit id. Anything else is never handed to Git as one. */
export function isCommitId(value: unknown): value is string { return typeof value === 'string' && SHA.test(value); }

/**
 * Why a branch name read from an archive must not reach Git, or null when it may.
 *
 * An archive is not trusted: a name that starts with a dash would be read as an option by
 * `git branch`, and a name Git itself refuses (`..`, `@{`, a trailing `.lock`, control characters,
 * spaces, a leading or trailing slash) names no branch at all. The rule here is deliberately the
 * strict subset of Git's own that this feature ever writes, and the checks that Git can make
 * (`check-ref-format`) are made again by `restoreBranch` before anything is created.
 */
export function branchNameProblem(name: unknown): string | null {
  if (typeof name !== 'string' || name.length === 0) return 'the branch name is empty';
  if (name.length > 255) return 'the branch name is too long';
  if (name.startsWith('-')) return 'the branch name starts with a dash, which Git would read as an option';
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is refused here.
  if (/[\u0000-\u0020\u007f~^:?*\[\\]/.test(name)) return 'the branch name contains a character Git does not allow in a branch name';
  if (name.startsWith('/') || name.endsWith('/') || name.endsWith('.') || name.endsWith('.lock')) return 'the branch name is not one Git accepts';
  if (name.includes('..') || name.includes('//') || name.includes('@{') || name === '@') return 'the branch name is not one Git accepts';
  // Git accepts the name HEAD as a ref name but refuses it as a branch, and a worktree added on it would resolve to the repository HEAD.
  if (name === 'HEAD') return 'the branch name HEAD is reserved by Git';
  if (name.split('/').some(part => part.startsWith('.') || part.endsWith('.lock'))) return 'the branch name is not one Git accepts';
  return null;
}

async function resolveCommit(run: GitRunner, ref: string, signal?: AbortSignal): Promise<string | null> {
  const result = await run(['rev-parse', '--verify', '--quiet', ref + '^{commit}'], signal === undefined ? {} : { signal });
  const value = result.stdout.trim();
  return result.exitCode === 0 && SHA.test(value) ? value : null;
}

function firstLine(text: string): string {
  return text.trim().split('\n').find(line => line.trim() !== '')?.trim() ?? 'Git gave no reason.';
}

/**
 * Write the bundle of one branch to `file` and describe it.
 *
 * Only the commits the base does not already hold travel. A branch whose commits
 * are all in the base writes no file. When the base cannot be resolved the bundle
 * is complete, so an import never depends on a repository state it cannot see.
 */
export async function exportBranch(input: { run: GitRunner; branch: string; defaultBranch: string | null; file: string; signal?: AbortSignal }): Promise<ExportedBranch> {
  const { run, branch, file } = input;
  const options = input.signal === undefined ? {} : { signal: input.signal };
  const tip = await resolveCommit(run, 'refs/heads/' + branch, input.signal);
  if (tip === null) throw new Error('The branch "' + branch + '" does not exist in the repository.');
  const baseRef = input.defaultBranch === null ? null : await resolveCommit(run, input.defaultBranch, input.signal);
  let mergeBase: string | null = null;
  if (baseRef !== null) {
    const found = await run(['merge-base', tip, baseRef], options);
    const value = found.stdout.trim();
    mergeBase = found.exitCode === 0 && SHA.test(value) ? value : null;
  }
  if (mergeBase !== null && mergeBase === tip) return { name: branch, tip, base: tip, bundled: false };
  const args = mergeBase === null
    ? ['bundle', 'create', file, 'refs/heads/' + branch]
    : ['bundle', 'create', file, 'refs/heads/' + branch, '--not', mergeBase];
  const created = await run(args, options);
  if (created.exitCode !== 0) throw new Error('Git could not bundle "' + branch + '": ' + firstLine(created.stderr));
  return { name: branch, tip, base: mergeBase, bundled: true };
}

/**
 * Bring one branch into the repository without moving anything that exists.
 *
 * An existing branch at the exported commit is reused. An existing branch anywhere
 * else is kept and reported. A bundle is verified against the repository before it
 * is fetched, and the fetch targets only a branch that does not exist, so no commit
 * of the destination is rewritten.
 */
export async function restoreBranch(input: { run: GitRunner; branch: ExportedBranch; file: string | null; signal?: AbortSignal }): Promise<BranchRestore> {
  const { run, branch, file } = input;
  const options = input.signal === undefined ? {} : { signal: input.signal };
  const fail = (reason: string): BranchRestore => ({ status: 'failed', name: typeof branch.name === 'string' ? branch.name : '', reason });
  // The record comes from an archive, so nothing in it is an argument to Git until it has been checked here.
  const problem = branchNameProblem(branch.name);
  if (problem !== null) return fail('The archive names a branch Git cannot accept: ' + problem + '.');
  if (!isCommitId(branch.tip)) return fail('The archive does not carry a valid commit id for branch "' + branch.name + '", so the branch was not restored.');
  if (branch.base !== null && !isCommitId(branch.base)) return fail('The archive does not carry a valid base commit for branch "' + branch.name + '", so the branch was not restored.');
  // Git has the last word on what a branch name is.
  const checked = await run(['check-ref-format', 'refs/heads/' + branch.name], options);
  if (checked.exitCode !== 0) return fail('Git does not accept "' + branch.name + '" as a branch name, so the branch was not restored.');
  const ref = 'refs/heads/' + branch.name;
  const existing = await resolveCommit(run, ref, input.signal);
  if (existing !== null) {
    if (existing === branch.tip) return { status: 'reused', name: branch.name, tip: branch.tip };
    return { status: 'kept', name: branch.name, reason: 'The branch "' + branch.name + '" already exists at another commit (' + existing.slice(0, 12) + ', exported at ' + branch.tip.slice(0, 12) + '); it was not moved.' };
  }
  if (!branch.bundled || file === null) {
    // Nothing beyond the base travelled, so the commit must already be here.
    if (await resolveCommit(run, branch.tip, input.signal) === null) {
      return { status: 'failed', name: branch.name, reason: 'The commit ' + branch.tip.slice(0, 12) + ' of branch "' + branch.name + '" is not in this repository, and the archive carries no bundle for it.' };
    }
    // update-ref takes a full ref and an exact id and never reads either as an option; the empty old value
    // makes it fail when the branch appeared in the meantime, instead of moving it.
    const made = await run(['update-ref', ref, branch.tip, ''], options);
    return made.exitCode === 0
      ? { status: 'created', name: branch.name, tip: branch.tip }
      : { status: 'failed', name: branch.name, reason: 'Git could not create the branch: ' + firstLine(made.stderr) };
  }
  const verified = await run(['bundle', 'verify', file], options);
  if (verified.exitCode !== 0) {
    return { status: 'failed', name: branch.name, reason: 'The bundle of branch "' + branch.name + '" needs commits this repository does not have (' + (branch.base === null ? 'unknown base' : 'base ' + branch.base.slice(0, 12)) + '): ' + firstLine(verified.stderr) };
  }
  const fetched = await run(['fetch', '--no-tags', '--quiet', file, ref + ':' + ref], options);
  if (fetched.exitCode !== 0) return { status: 'failed', name: branch.name, reason: 'Git could not fetch the bundle: ' + firstLine(fetched.stderr) };
  const landed = await resolveCommit(run, ref, input.signal);
  if (landed !== branch.tip) {
    return { status: 'failed', name: branch.name, reason: 'The restored branch "' + branch.name + '" is at ' + String(landed?.slice(0, 12)) + ', not at the exported commit ' + branch.tip.slice(0, 12) + '.' };
  }
  return { status: 'created', name: branch.name, tip: branch.tip };
}
