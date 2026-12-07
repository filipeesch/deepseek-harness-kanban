import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { resolveRepository } from '../../src/host/git-repository.js';
import type { CommandResult, GitExecutor } from '../../src/shared/ports.js';
import type { GitProject } from '../../src/shared/types.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

async function directory(prefix: string): Promise<string> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), prefix)));
  roots.push(root);
  return root;
}

/** A Git executor that answers the repository resolution and records every invocation. */
function executor(root: string, output: (args: string[]) => string): GitExecutor & { runs: string[][] } {
  const runs: string[][] = [];
  return {
    runs,
    async assertPolicy() {},
    async run(_project, args, _sessionIds, _signal, _write, _deadline): Promise<CommandResult> {
      runs.push(args);
      return { exitCode: 0, stdout: output(args), stderr: '' };
    },
  };
}

function project(root: string): GitProject {
  return { id: 'p', projectKey: 'p', name: 'P', projectPath: root, gitRootPath: root, defaultBranch: 'main' } as GitProject;
}

describe('resolveRepository', () => {
  it('reads the repository root and common directory in one invocation', async () => {
    const root = await directory('dsh-kanban-repository-');
    const common = path.join(root, '.git');
    await mkdir(common, { recursive: true });
    const git = executor(root, args => args.includes('--git-common-dir') ? root + '\n' + '.git\n' : '');
    const repository = await resolveRepository(git, project(root), []);
    expect(git.runs).toEqual([['-C', root, 'rev-parse', '--show-toplevel', '--git-common-dir']]);
    expect(repository.root).toBe(root);
    expect(repository.commonDirectory).toBe(common);
  });

  it('refuses a repository whose reported root is not the configured root', async () => {
    const root = await directory('dsh-kanban-repository-');
    const elsewhere = await directory('dsh-kanban-elsewhere-');
    const git = executor(root, () => elsewhere + '\n.git\n');
    await expect(resolveRepository(git, project(root), [])).rejects.toMatchObject({ code: 'INVALID_GIT_ROOT' });
  });

  it('refuses an output that does not carry both facts', async () => {
    const root = await directory('dsh-kanban-repository-');
    const git = executor(root, () => root + '\n');
    await expect(resolveRepository(git, project(root), [])).rejects.toMatchObject({ code: 'INVALID_GIT_OUTPUT' });
  });

  it('refuses a project outside its configured Git root before reading Git', async () => {
    const root = await directory('dsh-kanban-repository-');
    const elsewhere = await directory('dsh-kanban-outside-');
    const git = executor(root, () => '');
    await expect(resolveRepository(git, { ...project(root), projectPath: elsewhere }, [])).rejects.toMatchObject({ code: 'PROJECT_OUTSIDE_GIT_ROOT' });
    expect(git.runs).toEqual([]);
  });
});
