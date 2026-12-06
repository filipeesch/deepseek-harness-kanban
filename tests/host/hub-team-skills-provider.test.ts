import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import { SkillRegistry, renderSkillContent, type SkillCandidate, type SkillProvider } from '@deepseek-ai/dsh-skill';
import { createScope, scopeOf, scopeTarget, type ScopeKey } from '@deepseek-ai/dsh-scope';
import { DirectoryTeamFileStore, TeamFileDirectory } from '../../src/host/sharing/team-file-directory.js';
import type { TeamFileStoreResolution } from '../../src/host/sharing/team-file-store.js';
import { HubTeamSkills } from '../../src/host/hub-skills/mount.js';
import { HUB_SKILL_PROVIDER } from '../../src/host/hub-skills/layout.js';
import type { HubSkillScope } from '../../src/host/hub-skills/source.js';

const roots: string[] = [];
const reports: unknown[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  reports.length = 0;
});

/** One Hub's bound local folder, created under the test's own temporary root. */
async function hubFolder(): Promise<string> {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'dsh-kanban-hub-skills-provider-')));
  roots.push(root);
  const folder = path.join(root, 'team');
  await mkdir(path.join(folder, 'team-files'), { recursive: true });
  return folder;
}

function definition(name: string, description: string, body = 'Body of ' + name, extra: string[] = []): string {
  return ['---', 'name: ' + name, 'description: ' + description, ...extra, '---', '', body].join('\n');
}

async function writeSkill(folder: string, name: string, description: string, body?: string, extra: string[] = []): Promise<void> {
  const directory = path.join(folder, 'team-files', 'skills', name);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'SKILL.md'), definition(name, description, body, extra), 'utf8');
}

function storeFor(folder: string): DirectoryTeamFileStore {
  return new DirectoryTeamFileStore(new TeamFileDirectory(path.join(folder, 'team-files')));
}

function resolutionFor(folder: string): TeamFileStoreResolution {
  return { store: storeFor(folder), provider: 'local-folder', label: 'Local folder', address: folder };
}

function ordinary(name: string, description: string, providerName: string): SkillProvider {
  return {
    name: providerName,
    list: async () => [{
      name, description, rank: 100, provider: providerName, source: 'project',
      invocation: { modelInvocable: true, userInvocable: true },
      locator: { description },
    } satisfies SkillCandidate],
    get: async (candidate) => ({ ...candidate, content: 'Ordinary ' + name }),
  };
}

interface ComposeOptions {
  readonly hubs?: Record<string, string>;
  readonly scopes?: Record<string, HubSkillScope | undefined>;
  readonly presets?: ReadonlyArray<{ readonly name: string; readonly provider: SkillProvider }>;
}

interface Built {
  readonly ctx: Context;
  readonly mounted: HubTeamSkills;
  readonly presetKey: ScopeKey;
  /** The Hub → folder routes, mutable so one test can rebind a Hub. */
  readonly hubs: Record<string, string>;
  /** Run one step boundary for a mounted conversation. */
  readonly step: (agentKey: ScopeKey, sessionId: string) => Promise<void>;
  /** How many native catalog-change notifications the registry announced. */
  readonly changes: () => number;
  /** Create one agent-like scope below the preset and mount the provider on it. */
  readonly mountAgent: (sessionId: string, parent?: ScopeKey) => { key: ScopeKey; agent: object; dispose: () => Promise<void> };
}

async function compose(options: ComposeOptions = {}): Promise<Built> {
  const ctx = new Context();
  await ctx.plugin(SkillRegistry);
  let changes = 0;
  ctx.on('skills/change', () => { changes += 1; });
  const preset = createScope(ctx, { preset: true });
  const presetKey = scopeOf(preset.ctx) as ScopeKey;
  for (const entry of options.presets ?? []) {
    preset.ctx.inject(['skills'], child => { child.skills.registerProvider(() => entry.provider); });
  }
  const hubs = options.hubs ?? {};
  const scopes = options.scopes ?? {};
  const mounted = new HubTeamSkills({
    scope: async sessionId => scopes[sessionId],
    binding: hubId => {
      const folder = hubs[hubId];
      return folder === undefined ? undefined : resolutionFor(folder);
    },
    report: error => { reports.push(error); },
  });
  const step = async (agentKey: ScopeKey, sessionId: string): Promise<void> => {
    const agent = { id: sessionId };
    const carrier = scopeTarget(agent, agentKey);
    const signal = new AbortController().signal;
    const waterfall = (ctx as unknown as { waterfall: (...args: unknown[]) => Promise<unknown> }).waterfall.bind(ctx);
    await waterfall(carrier, 'agent/pre-step', { agent, messages: [], signal }, async () => ({ kind: 'continue' }));
  };
  const mountAgent = (sessionId: string, parent = presetKey) => {
    const key = {};
    const scope = createScope(ctx, key, { parent });
    const agent = { id: sessionId, ctx: scope.ctx };
    mounted.attach(agent);
    return { key, agent, dispose: async () => { await mounted.release(agent); await scope.dispose(); } };
  };
  return { ctx, mounted, presetKey, hubs, step, changes: () => changes, mountAgent };
}

function names(skills: ReadonlyArray<{ name: string; provider: string }>): string[] {
  return skills.map(skill => skill.name + '@' + skill.provider);
}

/** Poll until an observation settles, without any step boundary. */
async function eventually(read: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    if (await read()) return;
    if (Date.now() >= deadline) throw new Error('the fresh observation never settled');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

describe('Hub team skills through the native registry', () => {
  it('offers a Hub skill and a verified local resource locator to its own conversation', async () => {
    const folder = await hubFolder();
    await writeSkill(folder, 'release-notes', 'Write release notes', 'Draft them.');
    const built = await compose({ hubs: { 'hub-a': folder }, scopes: { 'session-1': { hubId: 'hub-a', via: 'card' } } });
    const agent = built.mountAgent('session-1');
    const listed = await built.ctx.skills.list({ scope: agent.key });
    expect(names(listed)).toEqual(['release-notes@' + HUB_SKILL_PROVIDER]);
    const loaded = await built.ctx.skills.get('release-notes', { scope: agent.key });
    expect(loaded?.content).toBe('Draft them.');
    const hint = loaded?.resourceBase?.kind === 'opaque' ? loaded.resourceBase.description : '';
    // HTS-07: the native hint names the actual local directory and keeps the Team Files path.
    expect(hint).toContain(await realpath(path.join(folder, 'team-files', 'skills', 'release-notes')));
    expect(hint).toContain('read_team_file');
    expect(hint).toContain('skills/release-notes');
    expect(renderSkillContent(loaded!).startsWith('<skill_content name="release-notes">')).toBe(true);
    await agent.dispose();
    await built.mounted.dispose();
  });

  it('never contributes another conversation\'s or an inherited Hub skills', async () => {
    const first = await hubFolder();
    await writeSkill(first, 'review', 'Hub A review');
    const second = await hubFolder();
    await writeSkill(second, 'deploy', 'Hub B deploy');
    const built = await compose({
      hubs: { 'hub-a': first, 'hub-b': second },
      scopes: { 'card-a': { hubId: 'hub-a', via: 'card' }, 'child-b': { hubId: 'hub-b', via: 'lineage' }, 'chat-1': undefined },
      presets: [{ name: 'project-skills', provider: ordinary('native', 'Native skill', 'project-skills') }],
    });
    const card = built.mountAgent('card-a');
    const child = built.mountAgent('child-b');
    // HTS-01: a descendant viewer of another agent's layer receives nothing from it.
    const descendant = built.mountAgent('descendant', card.key);
    expect(names(await built.ctx.skills.list({ scope: card.key }))).toEqual(['native@project-skills', 'review@' + HUB_SKILL_PROVIDER]);
    expect(names(await built.ctx.skills.list({ scope: child.key }))).toEqual(['deploy@' + HUB_SKILL_PROVIDER, 'native@project-skills']);
    expect(names(await built.ctx.skills.list({ scope: descendant.key }))).toEqual(['native@project-skills']);
    expect(await built.ctx.skills.get('review', { scope: descendant.key })).toBeUndefined();
    expect((await built.ctx.skills.get('deploy', { scope: card.key }))).toBeUndefined();
    await card.dispose();
    await child.dispose();
    await descendant.dispose();
    await built.mounted.dispose();
  });

  it('never replaces an ordinary skill of the same name', async () => {
    const folder = await hubFolder();
    await writeSkill(folder, 'review', 'Team review');
    const built = await compose({
      hubs: { 'hub-a': folder },
      scopes: { 'session-1': { hubId: 'hub-a', via: 'card' } },
      presets: [{ name: 'project-skills', provider: ordinary('review', 'Project review', 'project-skills') }],
    });
    const agent = built.mountAgent('session-1');
    expect(names(await built.ctx.skills.list({ scope: agent.key }))).toEqual(['review@project-skills']);
    expect((await built.ctx.skills.get('review', { scope: agent.key }))?.provider).toBe('project-skills');
    // The Hub entry keeps its declared invocation flags even while it is shadowed.
    const hubOnly = await compose({ hubs: { 'hub-a': folder }, scopes: { 'session-2': { hubId: 'hub-a', via: 'card' } } });
    const second = hubOnly.mountAgent('session-2');
    const [summary] = await hubOnly.ctx.skills.list({ scope: second.key });
    expect(summary?.invocation).toEqual({ modelInvocable: true, userInvocable: true });
    await second.dispose();
    await hubOnly.mounted.dispose();
    await agent.dispose();
    await built.mounted.dispose();
  });

  it('serves the current body and refreshes the catalog at the next step', async () => {
    const folder = await hubFolder();
    await writeSkill(folder, 'review', 'First description', 'First body');
    const built = await compose({ hubs: { 'hub-a': folder }, scopes: { 'session-1': { hubId: 'hub-a', via: 'card' } } });
    const agent = built.mountAgent('session-1');
    expect(names(await built.ctx.skills.list({ scope: agent.key }))).toEqual(['review@' + HUB_SKILL_PROVIDER]);
    const before = built.changes();
    // A body-only edit is not catalog-relevant: the next step must not announce it.
    await writeSkill(folder, 'review', 'First description', 'Second body');
    await built.step(agent.key, 'session-1');
    expect(built.changes()).toBe(before);
    expect(names(await built.ctx.skills.list({ scope: agent.key }))).toEqual(['review@' + HUB_SKILL_PROVIDER]);
    expect((await built.ctx.skills.get('review', { scope: agent.key }))?.content).toBe('Second body');
    // A description edit is catalog-relevant.
    await writeSkill(folder, 'review', 'Second description', 'Second body');
    await built.step(agent.key, 'session-1');
    expect(built.changes()).toBeGreaterThan(before);
    expect((await built.ctx.skills.list({ scope: agent.key })).map(skill => skill.description)).toEqual(['Second description']);
    await agent.dispose();
    await built.mounted.dispose();
  });

  it('re-reads metadata on an equal-stat edit and on a replacement binding', async () => {
    const folder = await hubFolder();
    await writeSkill(folder, 'review', 'First description', 'First body');
    const built = await compose({ hubs: { 'hub-a': folder }, scopes: { 'session-1': { hubId: 'hub-a', via: 'card' } } });
    const agent = built.mountAgent('session-1');
    expect((await built.ctx.skills.list({ scope: agent.key }))[0]?.description).toBe('First description');
    const definitionPath = path.join(folder, 'team-files', 'skills', 'review', 'SKILL.md');
    const stat = await import('node:fs/promises').then(fs => fs.stat(definitionPath));
    // HTS-05: same size and same mtime, different content and invocation policy.
    await writeSkill(folder, 'review', 'Second descriptio', 'First body', ['disable-model-invocation: true']);
    await utimes(definitionPath, stat.atime, stat.mtime);
    await built.step(agent.key, 'session-1');
    const [updated] = await built.ctx.skills.list({ scope: agent.key });
    expect(updated?.description).toBe('Second descriptio');
    expect(updated?.invocation).toEqual({ modelInvocable: false, userInvocable: true });
    // A replacement binding with an equal-stat record is read from the new bytes.
    const replacement = await hubFolder();
    await writeSkill(replacement, 'review', 'Replacement description');
    const replacementDefinition = path.join(replacement, 'team-files', 'skills', 'review', 'SKILL.md');
    await utimes(replacementDefinition, stat.atime, stat.mtime);
    built.hubs['hub-a'] = replacement;
    await built.step(agent.key, 'session-1');
    expect((await built.ctx.skills.list({ scope: agent.key }))[0]?.description).toBe('Replacement description');
    expect((await built.ctx.skills.get('review', { scope: agent.key }))?.content).toContain('Body of review');
    await agent.dispose();
    await built.mounted.dispose();
  });

  it('refreshes a selector request after a local change without any step', async () => {
    const folder = await hubFolder();
    await writeSkill(folder, 'review', 'Review');
    const built = await compose({ hubs: { 'hub-a': folder }, scopes: { 'session-1': { hubId: 'hub-a', via: 'card' } } });
    const agent = built.mountAgent('session-1');
    expect(names(await built.ctx.skills.list({ scope: agent.key }))).toEqual(['review@' + HUB_SKILL_PROVIDER]);
    // HTS-04: warm the native catalog, then change the local copy only.
    await writeSkill(folder, 'deploy', 'Deploy');
    await eventually(async () => (await built.ctx.skills.list({ scope: agent.key })).length === 2);
    await writeSkill(folder, 'review', 'Review again');
    await eventually(async () => (await built.ctx.skills.list({ scope: agent.key })).some(skill => skill.description === 'Review again'));
    // Losing the binding drops the contribution without a step in between.
    built.mounted.refreshAll();
    const lost = await compose({ hubs: {}, scopes: { 'session-1': { hubId: 'hub-a', via: 'card' } } });
    const lostAgent = lost.mountAgent('session-1');
    expect(await lost.ctx.skills.list({ scope: lostAgent.key })).toEqual([]);
    await lostAgent.dispose();
    await lost.mounted.dispose();
    await agent.dispose();
    await built.mounted.dispose();
  });

  it('stops offering and loading a removed definition after the next step', async () => {
    const folder = await hubFolder();
    await writeSkill(folder, 'review', 'Review');
    const built = await compose({ hubs: { 'hub-a': folder }, scopes: { 'session-1': { hubId: 'hub-a', via: 'card' } } });
    const agent = built.mountAgent('session-1');
    expect(names(await built.ctx.skills.list({ scope: agent.key }))).toEqual(['review@' + HUB_SKILL_PROVIDER]);
    await rm(path.join(folder, 'team-files', 'skills', 'review'), { recursive: true, force: true });
    expect(await built.ctx.skills.get('review', { scope: agent.key })).toBeUndefined();
    await built.step(agent.key, 'session-1');
    expect(await built.ctx.skills.list({ scope: agent.key })).toEqual([]);
    await agent.dispose();
    await built.mounted.dispose();
  });

  it('drops the provider when the conversation is released', async () => {
    const folder = await hubFolder();
    await writeSkill(folder, 'review', 'Review');
    const built = await compose({ hubs: { 'hub-a': folder }, scopes: { 'session-1': { hubId: 'hub-a', via: 'card' } } });
    const agent = built.mountAgent('session-1');
    expect(names(await built.ctx.skills.list({ scope: agent.key }))).toEqual(['review@' + HUB_SKILL_PROVIDER]);
    await built.mounted.release(agent.agent);
    expect(await built.ctx.skills.list({ scope: agent.key })).toEqual([]);
    expect(built.mounted.mountedCount()).toBe(0);
    await agent.dispose();
    await built.mounted.dispose();
  });

  it('reflects an authored skill immediately after the host reports the write', async () => {
    const folder = await hubFolder();
    const built = await compose({ hubs: { 'hub-a': folder }, scopes: { 'session-1': { hubId: 'hub-a', via: 'card' } } });
    const agent = built.mountAgent('session-1');
    expect(await built.ctx.skills.list({ scope: agent.key })).toEqual([]);
    await writeSkill(folder, 'fresh', 'Just authored');
    built.mounted.refreshAll();
    expect(names(await built.ctx.skills.list({ scope: agent.key }))).toEqual(['fresh@' + HUB_SKILL_PROVIDER]);
    await agent.dispose();
    await built.mounted.dispose();
  });

  it('hides an ineligible definition while the rest of the catalog still works', async () => {
    const folder = await hubFolder();
    await writeSkill(folder, 'broken', 'Broken');
    await writeFile(path.join(folder, 'team-files', 'skills', 'broken', 'SKILL.md'), 'no frontmatter', 'utf8');
    await writeSkill(folder, 'mismatch', 'Mismatch');
    await writeFile(path.join(folder, 'team-files', 'skills', 'mismatch', 'SKILL.md'), definition('other', 'Declared another name'), 'utf8');
    await writeSkill(folder, 'good', 'Healthy definition');
    const built = await compose({
      hubs: { 'hub-a': folder },
      scopes: { 'session-1': { hubId: 'hub-a', via: 'card' } },
      presets: [{ name: 'project-skills', provider: ordinary('native', 'Native skill', 'project-skills') }],
    });
    const agent = built.mountAgent('session-1');
    expect(names(await built.ctx.skills.list({ scope: agent.key }))).toEqual(['good@' + HUB_SKILL_PROVIDER, 'native@project-skills']);
    await agent.dispose();
    await built.mounted.dispose();
  });
});
