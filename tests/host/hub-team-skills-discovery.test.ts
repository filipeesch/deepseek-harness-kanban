import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { KanbanError } from '../../src/shared/errors.js';
import { DirectoryTeamFileStore, TeamFileDirectory } from '../../src/host/sharing/team-file-directory.js';
import { TeamFiles } from '../../src/host/team-files/service.js';
import { HUB_SKILL_MAX_ENTRIES } from '../../src/host/hub-skills/layout.js';
import { readLocalHubSkills } from '../../src/host/hub-skills/directory.js';

const roots: string[] = [];

async function workspace(): Promise<{ root: string; teamFiles: string; close: () => Promise<void> }> {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'dsh-kanban-hub-skills-directory-')));
  roots.push(root);
  const teamFiles = path.join(root, 'team-files');
  await mkdir(teamFiles, { recursive: true });
  return { root, teamFiles, close: async () => { await rm(root, { recursive: true, force: true }); } };
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function definition(name: string, description = 'Description of ' + name, body = 'Body of ' + name): string {
  return ['---', 'name: ' + name, 'description: ' + description, '---', '', body].join('\n');
}

async function putSkill(teamFiles: string, name: string, content = definition(name)): Promise<string> {
  const directory = path.join(teamFiles, 'skills', name);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'SKILL.md'), content, 'utf8');
  return directory;
}

describe('Hub skill local directory', () => {
  it('offers only contained definitions and reads their resources', async () => {
    const fixture = await workspace();
    try {
      await putSkill(fixture.teamFiles, 'release-notes', definition('release-notes', 'Write release notes'));
      await writeFile(path.join(fixture.teamFiles, 'skills', 'release-notes', 'notes.txt'), 'helper', 'utf8');
      await writeFile(path.join(fixture.teamFiles, 'docs.md'), '# Not a skill', 'utf8');
      await writeFile(path.join(fixture.teamFiles, 'skills', 'loose.md'), definition('loose'), 'utf8');
      await putSkill(fixture.teamFiles, 'other', 'no frontmatter');
      const observed = await readLocalHubSkills(fixture.teamFiles);
      // The view returns contained definitions; frontmatter validation happens above it.
      expect(observed.files.map(file => file.name)).toEqual(['other', 'release-notes']);
      const releaseNotes = observed.files.find(file => file.name === 'release-notes');
      expect(releaseNotes?.directory).toBe(await realpath(path.join(fixture.teamFiles, 'skills', 'release-notes')));
      expect(releaseNotes?.definition).toBe(await realpath(path.join(fixture.teamFiles, 'skills', 'release-notes', 'SKILL.md')));
    } finally {
      await fixture.close();
    }
  });

  it('never visits an unrelated subtree, even one it cannot read', async () => {
    const fixture = await workspace();
    try {
      await putSkill(fixture.teamFiles, 'release-notes');
      const unreadable = path.join(fixture.teamFiles, 'kanban-boards');
      await mkdir(unreadable, { recursive: true });
      await writeFile(path.join(unreadable, 'board.jsonl'), '{}', 'utf8');
      await rm(unreadable, { recursive: true, force: true });
      await mkdir(unreadable, { recursive: true });
      const { chmod } = await import('node:fs/promises');
      await chmod(unreadable, 0o000);
      try {
        const observed = await readLocalHubSkills(fixture.teamFiles);
        expect(observed.files.map(file => file.name)).toEqual(['release-notes']);
      } finally {
        await chmod(unreadable, 0o700);
      }
    } finally {
      await fixture.close();
    }
  });

  it('contributes nothing when the local copy or the reserved root is absent', async () => {
    const fixture = await workspace();
    try {
      const missing = await readLocalHubSkills(path.join(fixture.root, 'not-there'));
      expect(missing).toEqual({ root: undefined, skillsRoot: undefined, files: [] });
      const absentRoot = await readLocalHubSkills(fixture.teamFiles);
      expect(absentRoot.files).toEqual([]);
    } finally {
      await fixture.close();
    }
  });

  it('refuses a redirected reserved root or skill directory', async () => {
    const fixture = await workspace();
    try {
      // A skills root that is a symlink is refused wholesale.
      const elsewhere = path.join(fixture.root, 'elsewhere');
      await mkdir(elsewhere, { recursive: true });
      await symlink(elsewhere, path.join(fixture.teamFiles, 'skills'), 'dir');
      expect((await readLocalHubSkills(fixture.teamFiles)).files).toEqual([]);
      await rm(path.join(fixture.teamFiles, 'skills'));
      // A skill directory that redirects is refused, including a redirect inside the tree.
      const target = path.join(fixture.teamFiles, 'docs');
      await mkdir(target, { recursive: true });
      await writeFile(path.join(target, 'SKILL.md'), definition('redirected'), 'utf8');
      await mkdir(path.join(fixture.teamFiles, 'skills'), { recursive: true });
      await symlink(target, path.join(fixture.teamFiles, 'skills', 'redirected'), 'dir');
      expect((await readLocalHubSkills(fixture.teamFiles)).files).toEqual([]);
    } finally {
      await fixture.close();
    }
  });

  it('refuses a definition that is a symbolic link', async () => {
    const fixture = await workspace();
    try {
      await mkdir(path.join(fixture.teamFiles, 'skills', 'linked'), { recursive: true });
      const target = path.join(fixture.teamFiles, 'real-definition.md');
      await writeFile(target, definition('linked'), 'utf8');
      await symlink(target, path.join(fixture.teamFiles, 'skills', 'linked', 'SKILL.md'), 'file');
      expect((await readLocalHubSkills(fixture.teamFiles)).files).toEqual([]);
    } finally {
      await fixture.close();
    }
  });

  it('refuses a definition larger than its bound and caps the number of skills', async () => {
    const fixture = await workspace();
    try {
      const oversized = path.join(fixture.teamFiles, 'skills', 'oversized');
      await mkdir(oversized, { recursive: true });
      await writeFile(path.join(oversized, 'SKILL.md'), definition('oversized') + 'x'.repeat(300 * 1024), 'utf8');
      for (let index = 0; index < HUB_SKILL_MAX_ENTRIES + 3; index += 1) {
        await putSkill(fixture.teamFiles, 'skill-' + String(index).padStart(3, '0'));
      }
      const observed = await readLocalHubSkills(fixture.teamFiles);
      expect(observed.files).toHaveLength(HUB_SKILL_MAX_ENTRIES);
      expect(observed.files.map(file => file.name)).not.toContain('oversized');
    } finally {
      await fixture.close();
    }
  });
});

describe('Reserved Team Files containment', () => {
  function teamFilesFor(fixture: { teamFiles: string }): TeamFiles {
    const store = new DirectoryTeamFileStore(new TeamFileDirectory(fixture.teamFiles));
    return new TeamFiles({ store: () => ({ store, provider: 'local-folder', label: 'Local folder', address: fixture.teamFiles }), exclusive: async (_hubId, operation) => await operation() });
  }

  it('refuses a skill resource that resolves outside its skill directory', async () => {
    const fixture = await workspace();
    try {
      const skill = await putSkill(fixture.teamFiles, 'review');
      await writeFile(path.join(skill, 'inside.txt'), 'inside', 'utf8');
      const outside = path.join(fixture.teamFiles, 'docs', 'outside.txt');
      await mkdir(path.dirname(outside), { recursive: true });
      await writeFile(outside, 'outside', 'utf8');
      await symlink(outside, path.join(skill, 'escape.txt'), 'file');
      const teamFiles = teamFilesFor(fixture);
      expect((await teamFiles.read('hub-a', { path: 'skills/review/inside.txt' })).lines.map(line => line.text)).toEqual(['inside']);
      await expect(teamFiles.read('hub-a', { path: 'skills/review/escape.txt' })).rejects.toMatchObject({ code: 'TEAM_FILE_PATH_INVALID' });
      // Ordinary Team Files keep their own semantics.
      expect((await teamFiles.read('hub-a', { path: 'docs/outside.txt' })).lines.map(line => line.text)).toEqual(['outside']);
    } finally {
      await fixture.close();
    }
  });

  it('refuses a write through a redirected skill directory', async () => {
    const fixture = await workspace();
    try {
      const target = path.join(fixture.teamFiles, 'docs');
      await mkdir(target, { recursive: true });
      await mkdir(path.join(fixture.teamFiles, 'skills'), { recursive: true });
      await symlink(target, path.join(fixture.teamFiles, 'skills', 'redirected'), 'dir');
      const teamFiles = teamFilesFor(fixture);
      await expect(teamFiles.create('hub-a', { path: 'skills/redirected/SKILL.md', content: definition('redirected') })).rejects.toMatchObject({ code: 'TEAM_FILE_PATH_INVALID' });
      expect(await readLocalHubSkills(fixture.teamFiles)).toMatchObject({ files: [] });
      void KanbanError;
    } finally {
      await fixture.close();
    }
  });
});
