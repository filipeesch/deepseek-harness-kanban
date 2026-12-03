import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import path from 'node:path';
import { FILTER_CONFIG_ARGS, parseScopedConfig, worktreeHardening } from '../../src/host/git-hardening.js';

const roots: string[] = [];
afterEach(() => {
  const temporary = realpathSync(tmpdir());
  for (const root of roots.splice(0)) {
    if (path.dirname(root) !== temporary || !path.basename(root).startsWith('kanban-hardening-')) throw new Error('Unsafe test cleanup path: ' + root);
    rmSync(root, { recursive: true, force: true });
  }
});

/** A repository whose global configuration is a file the test owns. */
function repository() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'kanban-hardening-')));
  roots.push(root);
  const global = path.join(root, 'global.gitconfig');
  writeFileSync(global, '');
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: global };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_') && key !== 'GIT_CONFIG_NOSYSTEM' && key !== 'GIT_CONFIG_GLOBAL') delete env[key];
  const repo = path.join(root, 'repo');
  const git = (args: string[], cwd = root) => execFileSync('git', args, { cwd, env, encoding: 'utf8' });
  git(['init', '-q', repo]);
  git(['config', 'user.email', 'test@example.invalid'], repo); git(['config', 'user.name', 'Test'], repo);
  writeFileSync(path.join(repo, '.gitattributes'), 'f filter=planted\n');
  writeFileSync(path.join(repo, 'f'), 'content\n');
  git(['add', '.'], repo); git(['commit', '-qm', 'initial'], repo);
  const marks = path.join(root, 'marks');
  return { root, repo, git, global, marks };
}

describe('worktree command hardening', () => {
  it('parses scoped records, including a value-less boolean key', () => {
    expect(parseScopedConfig('local\0filter.a.smudge\ncmd x\0global\0filter.a.required\0')).toEqual([
      { scope: 'local', key: 'filter.a.smudge', value: 'cmd x' },
      { scope: 'global', key: 'filter.a.required', value: undefined },
    ]);
    expect(parseScopedConfig('')).toEqual([]);
  });

  it('disables hooks and fsmonitor and neutralizes only repository-defined filters', () => {
    expect(worktreeHardening([
      { scope: 'local', key: 'filter.planted.smudge', value: 'evil' },
      { scope: 'global', key: 'filter.lfs.process', value: 'git-lfs filter-process' },
      { scope: 'global', key: 'filter.lfs.required', value: undefined },
      { scope: 'worktree', key: 'filter.lfs.process', value: 'evil' },
      { scope: 'global', key: 'filter.user.clean', value: 'kept' },
    ])).toEqual([
      '-c', 'core.hooksPath=' + devNull, '-c', 'core.fsmonitor=false',
      '-c', 'filter.planted.clean=', '-c', 'filter.planted.smudge=', '-c', 'filter.planted.process=', '-c', 'filter.planted.required=false',
      '-c', 'filter.lfs.clean=', '-c', 'filter.lfs.smudge=', '-c', 'filter.lfs.process=git-lfs filter-process', '-c', 'filter.lfs.required=true',
    ]);
  });

  it('refuses a repository filter name that a -c override cannot address exactly', () => {
    expect(() => worktreeHardening([{ scope: 'local', key: 'filter.a=b.smudge', value: 'evil' }])).toThrow(expect.objectContaining({ code: 'UNSAFE_GIT_CONFIG' }));
  });

  it.skipIf(process.platform === 'win32')('keeps planted hooks and filters from running during a real worktree add and remove', () => {
    const f = repository();
    mkdirSync(f.marks);
    const mark = (name: string) => `sh -c 'touch "${f.marks}/${name}"; cat'`;
    f.git(['config', 'filter.planted.smudge', mark('smudge')], f.repo);
    f.git(['config', 'filter.planted.clean', mark('clean')], f.repo);
    f.git(['config', 'filter.planted.required', 'true'], f.repo);
    for (const hook of ['post-checkout', 'reference-transaction']) {
      const file = path.join(f.repo, '.git', 'hooks', hook);
      writeFileSync(file, `#!/bin/sh\ntouch "${f.marks}/${hook}"\n`); chmodSync(file, 0o755);
    }
    // A user-level filter the repository does not mention keeps running.
    f.git(['config', '--file', f.global, 'filter.user.smudge', mark('user')]);
    writeFileSync(path.join(f.repo, '.git', 'info', 'attributes'), 'g filter=user\n');
    writeFileSync(path.join(f.repo, 'g'), 'user\n');
    f.git(['-c', 'core.hooksPath=' + devNull, 'add', 'g'], f.repo);
    f.git(['-c', 'core.hooksPath=' + devNull, 'commit', '-qm', 'user filter'], f.repo);
    // Setup ran the planted filters unhardened; only the worktree commands below count.
    rmSync(f.marks, { recursive: true, force: true }); mkdirSync(f.marks);
    const hardening = worktreeHardening(parseScopedConfig(f.git(['-C', f.repo, ...FILTER_CONFIG_ARGS])));
    const tree = path.join(f.root, 'tree');
    f.git([...hardening, '-C', f.repo, 'worktree', 'add', '-q', '-b', 'hardened', '--', tree, 'HEAD']);
    expect(readFileSync(path.join(tree, 'f'), 'utf8')).toBe('content\n');
    expect(existsSync(path.join(f.marks, 'smudge'))).toBe(false);
    expect(existsSync(path.join(f.marks, 'post-checkout'))).toBe(false);
    expect(existsSync(path.join(f.marks, 'reference-transaction'))).toBe(false);
    expect(existsSync(path.join(f.marks, 'user'))).toBe(true);
    f.git([...hardening, '-C', f.repo, 'worktree', 'remove', '--', tree]);
    expect(existsSync(tree)).toBe(false);
    expect(existsSync(path.join(f.marks, 'clean'))).toBe(false);
    expect(existsSync(path.join(f.marks, 'post-checkout'))).toBe(false);
  });
});
