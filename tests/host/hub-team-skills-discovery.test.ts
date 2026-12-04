import { describe, expect, it } from 'vitest';
import { KanbanError } from '../../src/shared/errors.js';
import type {
  TeamFileContent,
  TeamFileEntry,
  TeamFileReadOptions,
  TeamFileStore,
  TeamFileStoreResolution,
  TeamFileWrite,
} from '../../src/host/sharing/team-file-store.js';
import { HubSkillSource, type HubSkillScope } from '../../src/host/hub-skills/source.js';
import { HUB_SKILL_MAX_ENTRIES } from '../../src/host/hub-skills/layout.js';

interface FakeFile { content: string; modifiedAt: string }

/** A read-only team file store that records every operation it receives. */
class FakeStore implements TeamFileStore {
  readonly files = new Map<string, FakeFile>();
  readonly calls: string[] = [];
  failList: Error | undefined;
  failReads = new Set<string>();
  private clock = 0;

  write_(path: string, content: string): void {
    this.clock += 1;
    this.files.set(path, { content, modifiedAt: '2026-01-01T00:00:0' + this.clock + '.000Z' });
  }

  async ensure(): Promise<void> { this.calls.push('ensure'); }
  async list(): Promise<TeamFileEntry[]> {
    this.calls.push('list');
    if (this.failList !== undefined) throw this.failList;
    return [...this.files].map(([path, file]) => ({ path, size: Buffer.byteLength(file.content, 'utf8'), modifiedAt: file.modifiedAt }));
  }
  async read(relative: string, options?: TeamFileReadOptions): Promise<TeamFileContent | null> {
    this.calls.push('read:' + relative);
    if (this.failReads.has(relative)) throw new KanbanError('TEAM_FILES_UNAVAILABLE', 'The team file cannot be read.');
    const file = this.files.get(relative);
    if (file === undefined) return null;
    const bytes = Buffer.from(file.content, 'utf8');
    if (options?.maxBytes !== undefined && bytes.byteLength > options.maxBytes) {
      throw new KanbanError('TEAM_FILE_TOO_LARGE', 'The team file is too large.');
    }
    return { path: relative, bytes, size: bytes.byteLength, modifiedAt: file.modifiedAt };
  }
  async create(relative: string, content: string): Promise<TeamFileWrite> {
    this.calls.push('create:' + relative);
    this.write_(relative, content);
    return { path: relative, size: Buffer.byteLength(content, 'utf8') };
  }
  async write(relative: string, content: string): Promise<TeamFileWrite> {
    this.calls.push('write:' + relative);
    this.write_(relative, content);
    return { path: relative, size: Buffer.byteLength(content, 'utf8') };
  }
  async move(from: string, to: string): Promise<{ path: string }> {
    this.calls.push('move:' + from);
    return { path: to };
  }
}

function skill(name: string, description = 'Description of ' + name, body = 'Body of ' + name): string {
  return ['---', 'name: ' + name, 'description: ' + description, '---', '', body].join('\n');
}

function source(store: FakeStore | undefined, options: {
  scope?: HubSkillScope | undefined;
  reports?: unknown[];
  scopes?: HubSkillScope[];
} = {}) {
  const reports = options.reports ?? [];
  const resolution: TeamFileStoreResolution | undefined = store === undefined ? undefined : {
    store, provider: 'local-folder', label: 'Local folder', address: '~/team',
  };
  return new HubSkillSource({
    sessionId: 'session-1',
    scope: async () => options.scope,
    binding: () => resolution,
    report: error => reports.push(error),
  });
}

const HUB: HubSkillScope = { hubId: 'hub-a', via: 'card' };

describe('Hub skill discovery', () => {
  it('discovers only the reserved definition entry points', async () => {
    const store = new FakeStore();
    store.write_('skills/release-notes/SKILL.md', skill('release-notes', 'Write release notes'));
    store.write_('skills/release-notes/scripts/collect.sh', '#!/bin/sh\n');
    store.write_('docs/guide.md', '# Guide');
    store.write_('skills/loose.md', skill('loose', 'A loose document'));
    store.write_('skills/release-notes/README.md', '# Notes');
    store.write_('skills/Bad_Name/SKILL.md', skill('Bad_Name', 'Invalid directory name'));
    store.write_('notes/skills/other/SKILL.md', skill('other', 'Not the reserved layout'));
    const observed = await source(store, { scope: HUB }).observe();
    expect(observed.entries.map(entry => entry.name)).toEqual(['release-notes']);
    expect(observed.entries[0]).toMatchObject({
      name: 'release-notes',
      description: 'Write release notes',
      directory: 'skills/release-notes',
      teamPath: 'skills/release-notes/SKILL.md',
    });
    // The resource beside the definition is reachable but is not itself a skill.
    expect(store.files.get('skills/release-notes/scripts/collect.sh')).toBeDefined();
    expect(observed.hubId).toBe('hub-a');
  });

  it('never writes, creates, or fetches anything', async () => {
    const store = new FakeStore();
    store.write_('skills/one/SKILL.md', skill('one'));
    const discovery = source(store, { scope: HUB });
    await discovery.observe();
    await discovery.load('one');
    expect(store.calls.filter(call => call === 'list' || call.startsWith('read:'))).toHaveLength(store.calls.length);
    expect(store.calls).not.toContain('ensure');
  });

  it('contributes nothing without an eligible Hub or a readable binding', async () => {
    const store = new FakeStore();
    store.write_('skills/one/SKILL.md', skill('one'));
    const unlinked = await source(store).observe();
    expect(unlinked.entries).toEqual([]);
    expect(unlinked.signature).toBe('none');
    expect(store.calls).toEqual([]);
    const unbound = await source(undefined, { scope: HUB }).observe();
    expect(unbound.entries).toEqual([]);
  });

  it('isolates a storage failure and reports it', async () => {
    const store = new FakeStore();
    store.failList = new KanbanError('TEAM_FILES_UNAVAILABLE', 'The folder is missing.');
    const reports: unknown[] = [];
    const observed = await source(store, { scope: HUB, reports }).observe();
    expect(observed.entries).toEqual([]);
    expect(observed.signature).toContain('unavailable:TEAM_FILES_UNAVAILABLE');
    expect(reports).toHaveLength(1);
  });

  it('skips one unreadable definition without failing the rest', async () => {
    const store = new FakeStore();
    store.write_('skills/one/SKILL.md', skill('one'));
    store.write_('skills/two/SKILL.md', skill('two'));
    store.failReads.add('skills/two/SKILL.md');
    const observed = await source(store, { scope: HUB }).observe();
    expect(observed.entries.map(entry => entry.name)).toEqual(['one']);
  });

  it('refuses invalid frontmatter, a mismatched name, and a binary definition', async () => {
    const store = new FakeStore();
    store.write_('skills/one/SKILL.md', 'no frontmatter');
    store.write_('skills/two/SKILL.md', skill('other-name'));
    store.write_('skills/three/SKILL.md', skill('three'));
    store.files.set('skills/binary/SKILL.md', { content: '\u0000\u0001', modifiedAt: '2026-01-01T00:00:09.000Z' });
    const observed = await source(store, { scope: HUB }).observe();
    expect(observed.entries.map(entry => entry.name)).toEqual(['three']);
  });

  it('bounds the number of skill directories one observation reads', async () => {
    const store = new FakeStore();
    for (let index = 0; index < HUB_SKILL_MAX_ENTRIES + 5; index += 1) {
      const name = 'skill-' + String(index).padStart(3, '0');
      store.write_('skills/' + name + '/SKILL.md', skill(name));
    }
    const observed = await source(store, { scope: HUB }).observe();
    expect(observed.entries).toHaveLength(HUB_SKILL_MAX_ENTRIES);
  });

  it('changes the signature when a definition changes and keeps it when nothing changed', async () => {
    const store = new FakeStore();
    store.write_('skills/one/SKILL.md', skill('one', 'First description'));
    const discovery = source(store, { scope: HUB });
    const first = await discovery.observe();
    const second = await discovery.observe();
    expect(second.signature).toBe(first.signature);
    store.write_('skills/one/SKILL.md', skill('one', 'Second description'));
    const third = await discovery.observe();
    expect(third.signature).not.toBe(first.signature);
    expect(third.entries[0]?.description).toBe('Second description');
  });

  it('loads the current bytes and refuses a removed or rewritten definition', async () => {
    const store = new FakeStore();
    store.write_('skills/one/SKILL.md', skill('one', 'First', 'First body'));
    const discovery = source(store, { scope: HUB });
    expect((await discovery.load('one'))?.skill.content).toBe('First body');
    store.write_('skills/one/SKILL.md', skill('one', 'Second', 'Second body'));
    expect((await discovery.load('one'))?.skill.content).toBe('Second body');
    store.write_('skills/one/SKILL.md', skill('renamed', 'Second', 'Second body'));
    expect(await discovery.load('one')).toBeUndefined();
    store.files.delete('skills/one/SKILL.md');
    expect(await discovery.load('one')).toBeUndefined();
  });

  it('refuses a load once the Hub is no longer eligible', async () => {
    const store = new FakeStore();
    store.write_('skills/one/SKILL.md', skill('one'));
    const discovery = new HubSkillSource({
      sessionId: 'session-1',
      scope: async () => undefined,
      binding: () => ({ store, provider: 'local-folder', label: 'Local folder', address: '~/team' }),
    });
    expect(await discovery.load('one')).toBeUndefined();
  });
});
