import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLocalFolderProviderDescriptor } from '../../src/host/sharing/local-folder-store.js';
import { createGitProviderDescriptor } from '../../src/host/sharing/git-store.js';
import { createGoogleDriveLocalProviderDescriptor } from '../../src/host/sharing/google-drive-local/descriptor.js';
import type { SharingBinding } from '../../src/host/sharing/provider.js';
import type { TeamFileStoreResolution } from '../../src/host/sharing/team-file-store.js';
import { HubSkillSource } from '../../src/host/hub-skills/source.js';
import { KanbanError } from '../../src/shared/errors.js';

const roots: string[] = [];

async function temporary(): Promise<string> {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'dsh-kanban-hub-skills-storage-')));
  roots.push(root);
  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function definition(name: string, description: string): string {
  return ['---', 'name: ' + name, 'description: ' + description, '---', '', 'Body.'].join('\n');
}

function sourceFor(resolution: TeamFileStoreResolution | undefined) {
  return new HubSkillSource({
    sessionId: 'session-1',
    scope: async () => ({ hubId: 'hub-a', via: 'card' }),
    binding: () => resolution,
  });
}

describe('Hub skill storage matrix', () => {
  it('discovers through the local folder binding and reads its resources', async () => {
    const root = await temporary();
    const folder = path.join(root, 'team');
    await mkdir(path.join(folder, 'team-files', 'skills', 'local-skill'), { recursive: true });
    await writeFile(path.join(folder, 'team-files', 'skills', 'local-skill', 'SKILL.md'), definition('local-skill', 'From a local folder'), 'utf8');
    const descriptor = createLocalFolderProviderDescriptor({ home: root, managedRoot: path.join(root, 'managed') });
    const binding: SharingBinding = { provider: 'local-folder', intervalMinutes: 1, settings: { path: folder } };
    const store = descriptor.createFileStore!('hub-a', binding, {});
    const source = sourceFor({ store, provider: 'local-folder', label: 'Local folder', address: folder });
    const observed = await source.observe();
    expect(observed.entries.map(entry => entry.name)).toEqual(['local-skill']);
    expect(observed.entries[0]?.localDirectory).toBe(await realpath(path.join(folder, 'team-files', 'skills', 'local-skill')));
    expect((await source.load('local-skill'))?.skill.description).toBe('From a local folder');
  });

  it('leaves a missing Git checkout untouched and discovers once the sharing schedule prepared it', async () => {
    const root = await temporary();
    const origin = path.join(root, 'origin');
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=test@example.com', '-c', 'user.name=Test', ...args], { cwd: origin, encoding: 'utf8' });
    await mkdir(origin, { recursive: true });
    git('init', '--initial-branch=main');
    await mkdir(path.join(origin, 'team-files', 'skills', 'git-skill'), { recursive: true });
    await writeFile(path.join(origin, 'team-files', 'skills', 'git-skill', 'SKILL.md'), definition('git-skill', 'From Git'), 'utf8');
    git('add', '-A');
    git('commit', '-m', 'publish a skill');
    const sharedRoot = path.join(root, 'shared');
    const descriptor = createGitProviderDescriptor({ root: sharedRoot });
    const binding: SharingBinding = { provider: 'git', intervalMinutes: 5, settings: { repository: origin } };
    const store = descriptor.createFileStore!('hub-a', binding, {});
    const source = sourceFor({ store, provider: 'git', label: 'Git repository', address: origin });
    // HTS-06: the first observation neither clones nor fetches anything.
    expect((await source.observe()).entries).toEqual([]);
    await expect(stat(path.join(sharedRoot, 'hub-a'))).rejects.toThrow();
    // The sharing schedule prepares the managed checkout, as it does on connect.
    await (store as unknown as { ensure(): Promise<void> }).ensure();
    expect((await source.observe()).entries.map(entry => entry.name)).toEqual(['git-skill']);
    // A team change that only exists on the remote stays out of a read: discovery never fetches.
    await mkdir(path.join(origin, 'team-files', 'skills', 'later-skill'), { recursive: true });
    await writeFile(path.join(origin, 'team-files', 'skills', 'later-skill', 'SKILL.md'), definition('later-skill', 'Not fetched yet'), 'utf8');
    git('add', '-A');
    git('commit', '-m', 'publish a second skill');
    expect((await source.observe()).entries.map(entry => entry.name)).toEqual(['git-skill']);
  });

  it('discovers through a Google Drive Local binding and stops when the mount disappears', async () => {
    const root = await temporary();
    const mountRoot = path.join(root, 'drive');
    const folder = path.join(mountRoot, 'Team');
    await mkdir(path.join(folder, 'team-files', 'skills', 'drive-skill'), { recursive: true });
    await writeFile(path.join(folder, 'team-files', 'skills', 'drive-skill', 'SKILL.md'), definition('drive-skill', 'From Drive'), 'utf8');
    let mounted = true;
    const location = { id: 'mount', rootPath: mountRoot, kind: 'account' as const, status: 'available' as const };
    const view = () => ({ state: 'ready' as const, locations: mounted ? [location] : [] });
    const discovery = {
      locate: async (candidate: string) => mounted ? { path: candidate, location } : undefined,
      roots: async () => view(),
      refresh: async () => view(),
    };
    const descriptor = createGoogleDriveLocalProviderDescriptor({ discovery, home: root, managedRoot: path.join(root, 'managed'), platform: 'darwin' });
    const binding: SharingBinding = { provider: 'google-drive-local', intervalMinutes: 1, settings: { path: folder, mountId: mountRoot } };
    const store = descriptor.createFileStore!('hub-a', binding, {});
    const source = sourceFor({ store, provider: 'google-drive-local', label: 'Google Drive Local', address: folder });
    expect((await source.observe()).entries.map(entry => entry.name)).toEqual(['drive-skill']);
    mounted = false;
    const unmounted = await source.observe();
    expect(unmounted.entries).toEqual([]);
  });

  it('contributes nothing when the Hub cannot serve team files', async () => {
    const unbound = sourceFor(undefined);
    expect(await unbound.observe()).toEqual({ entries: [], signature: 'none' });
    expect(await unbound.load('anything')).toBeUndefined();
    // An unsupported storage answers with a refusal at the binding boundary, which
    // the conversation-scoped binding adapter treats as no contribution.
    const refusal = new KanbanError('TEAM_FILES_UNSUPPORTED', 'Team files are unavailable with Google Drive.');
    const failing = new HubSkillSource({
      sessionId: 'session-1',
      scope: async () => ({ hubId: 'hub-a', via: 'card' }),
      binding: () => { throw refusal; },
    });
    expect((await failing.observe()).entries).toEqual([]);
  });
});
