import { devNull } from 'node:os';
import { KanbanError } from '../shared/errors.js';

/**
 * The configuration Git consults to run programs of its own during a worktree add,
 * remove, or repair. A worktree command runs without process confinement, while a
 * confined conversation can still write the repository's own `.git` directory, so
 * anything that directory can name must not run with the user's full privileges.
 */
const FILTER_COMMANDS = ['clean', 'smudge', 'process'] as const;
/** Scopes stored inside the repository, where a confined conversation can write. */
const REPOSITORY_SCOPES = new Set(['local', 'worktree']);

/** One `git config --show-scope -z --get-regexp` entry; a value-less key is a boolean true. */
export interface ScopedConfigEntry { scope: string; key: string; value: string | undefined }

/** The arguments that read every filter driver setting, with its scope, from one location. */
export const FILTER_CONFIG_ARGS = ['config', '--show-scope', '-z', '--get-regexp', '^filter\\.'];

/** Parse NUL-separated `scope\0key\nvalue\0` records. */
export function parseScopedConfig(output: string): ScopedConfigEntry[] {
  const parts = output.split('\0');
  const entries: ScopedConfigEntry[] = [];
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const scope = parts[index]!;
    const item = parts[index + 1]!;
    const newline = item.indexOf('\n');
    entries.push(newline < 0
      ? { scope, key: item, value: undefined }
      : { scope, key: item.slice(0, newline), value: item.slice(newline + 1) });
  }
  return entries;
}

/**
 * The `-c` overrides an unconfined worktree command runs with. Hooks resolve under the
 * null device, where no hook can exist, and fsmonitor is off. A filter driver that the
 * repository's own configuration defines or redefines keeps only what the user's global
 * and system configuration say about it: their commands, or none and not required. A
 * driver the repository never mentions, such as a globally installed Git LFS, is untouched.
 */
export function worktreeHardening(entries: readonly ScopedConfigEntry[]): string[] {
  const args = ['-c', 'core.hooksPath=' + devNull, '-c', 'core.fsmonitor=false'];
  const drivers = new Map<string, Array<ScopedConfigEntry & { variable: string }>>();
  for (const entry of entries) {
    if (!entry.key.startsWith('filter.')) continue;
    const end = entry.key.lastIndexOf('.');
    if (end <= 'filter.'.length) continue;
    const name = entry.key.slice('filter.'.length, end);
    const list = drivers.get(name) ?? [];
    list.push({ ...entry, variable: entry.key.slice(end + 1) });
    drivers.set(name, list);
  }
  for (const [name, list] of drivers) {
    if (!list.some(entry => REPOSITORY_SCOPES.has(entry.scope))) continue;
    // `git -c` splits at the first equals sign, so such a name cannot be overridden exactly.
    if (name.includes('=')) throw new KanbanError('UNSAFE_GIT_CONFIG', 'The repository defines a Git filter whose name cannot be neutralized for a worktree action.', { filter: name });
    const user = (variable: string): string | undefined => {
      const entry = list.filter(item => !REPOSITORY_SCOPES.has(item.scope) && item.variable === variable).at(-1);
      return entry === undefined ? undefined : entry.value ?? 'true';
    };
    for (const variable of FILTER_COMMANDS) args.push('-c', `filter.${name}.${variable}=${user(variable) ?? ''}`);
    args.push('-c', `filter.${name}.required=${user('required') ?? 'false'}`);
  }
  return args;
}
