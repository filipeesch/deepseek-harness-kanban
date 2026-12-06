import { mkdtemp, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { describe, expect, it } from 'vitest';
import { TeamFiles } from '../../src/host/team-files/service.js';
import { DirectoryTeamFileStore, TeamFileDirectory } from '../../src/host/sharing/team-file-directory.js';
import type { TeamFileStoreResolution } from '../../src/host/sharing/team-file-store.js';
import { HubSkillSource } from '../../src/host/hub-skills/source.js';

const DEFINITION = [
  '---',
  'name: ops-check',
  'description: Check the deployment',
  '---',
  '',
  'Run the helper only when the user asks.',
].join('\n');

async function workspace(): Promise<{ root: string; store: DirectoryTeamFileStore; teamFiles: TeamFiles; writes: string[]; close: () => Promise<void> }> {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'dsh-kanban-hub-skills-')));
  const store = new DirectoryTeamFileStore(new TeamFileDirectory(path.join(root, 'team-files')));
  const writes: string[] = [];
  const teamFiles = new TeamFiles(
    { store: () => resolution(store), exclusive: async (_hubId, operation) => await operation() },
    { onWrite: hubId => writes.push(hubId) },
  );
  return {
    root, store, teamFiles, writes,
    close: async () => { await rm(root, { recursive: true, force: true }); },
  };
}

function resolution(store: DirectoryTeamFileStore): TeamFileStoreResolution {
  return { store, provider: 'local-folder', label: 'Local folder', address: 'tmp' };
}

describe('Hub skill authoring through the existing Team Files tools', () => {
  it('creates a definition and its text asset, then edits both through the same service', async () => {
    const fixture = await workspace();
    try {
      await fixture.teamFiles.create('hub-a', { path: 'skills/ops-check/SKILL.md', content: DEFINITION });
      await fixture.teamFiles.create('hub-a', { path: 'skills/ops-check/scripts/check.sh', content: '#!/bin/sh\necho ok\n' });
      expect(fixture.writes).toEqual(['hub-a', 'hub-a']);
      const source = new HubSkillSource({
        sessionId: 'session-1',
        scope: async () => ({ hubId: 'hub-a', via: 'card' }),
        binding: () => resolution(fixture.store),
      });
      const authored = await source.observe();
      expect(authored.entries.map(entry => entry.name)).toEqual(['ops-check']);
      // The resource lives beside the definition and is not a skill of its own.
      const resource = await fixture.teamFiles.read('hub-a', { path: 'skills/ops-check/scripts/check.sh' });
      expect(resource.lines.map(line => line.text)).toContain('echo ok');
      await fixture.teamFiles.edit('hub-a', {
        path: 'skills/ops-check/SKILL.md',
        edits: [{ old: 'Run the helper only when the user asks.', new: 'Read the helper before running it.' }],
      });
      expect(fixture.writes).toHaveLength(3);
      expect((await source.load('ops-check'))?.skill.content).toBe('Read the helper before running it.');
      // Reads and searches never report a write.
      await fixture.teamFiles.search('hub-a', { path: 'skills/**' });
      await fixture.teamFiles.read('hub-a', { path: 'skills/ops-check/SKILL.md' });
      expect(fixture.writes).toHaveLength(3);
      // Deleting the definition removes the skill; the resource alone is not one.
      await fixture.teamFiles.remove('hub-a', { path: 'skills/ops-check/SKILL.md', confirmed: true });
      expect(fixture.writes).toHaveLength(4);
      expect((await source.observe()).entries).toEqual([]);
      expect(await source.load('ops-check')).toBeUndefined();
    } finally {
      await fixture.close();
    }
  });

  it('refuses a definition published outside the reserved layout as a skill', async () => {
    const fixture = await workspace();
    try {
      await fixture.teamFiles.create('hub-a', { path: 'docs/ops-check.md', content: DEFINITION });
      const source = new HubSkillSource({
        sessionId: 'session-1',
        scope: async () => ({ hubId: 'hub-a', via: 'card' }),
        binding: () => resolution(fixture.store),
      });
      expect((await source.observe()).entries).toEqual([]);
      expect(await source.load('ops-check')).toBeUndefined();
    } finally {
      await fixture.close();
    }
  });
});
