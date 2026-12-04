import { describe, expect, it } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import { SkillRegistry, renderSkillContent, type SkillCandidate, type SkillProvider } from '@deepseek-ai/dsh-skill';
import { createScope, scopeOf, scopeTarget, type ScopeKey } from '@deepseek-ai/dsh-scope';
import type {
  TeamFileContent,
  TeamFileEntry,
  TeamFileReadOptions,
  TeamFileStore,
  TeamFileStoreResolution,
  TeamFileWrite,
} from '../../src/host/sharing/team-file-store.js';
import { HubTeamSkills } from '../../src/host/hub-skills/mount.js';
import { HUB_SKILL_PROVIDER } from '../../src/host/hub-skills/layout.js';
import type { HubSkillScope } from '../../src/host/hub-skills/source.js';

/** One in-memory team files image shared by the Hubs of a test. */
class FakeStore implements TeamFileStore {
  readonly files = new Map<string, { content: string; modifiedAt: string }>();
  private clock = 0;

  put(path: string, content: string): void {
    this.clock += 1;
    this.files.set(path, { content, modifiedAt: '2026-01-01T00:00:00.' + String(this.clock).padStart(3, '0') + 'Z' });
  }
  remove(path: string): void { this.files.delete(path); }
  async ensure(): Promise<void> {}
  async list(): Promise<TeamFileEntry[]> {
    return [...this.files].map(([path, file]) => ({ path, size: Buffer.byteLength(file.content, 'utf8'), modifiedAt: file.modifiedAt }));
  }
  async read(relative: string, options?: TeamFileReadOptions): Promise<TeamFileContent | null> {
    const file = this.files.get(relative);
    if (file === undefined) return null;
    const bytes = Buffer.from(file.content, 'utf8');
    if (options?.maxBytes !== undefined && bytes.byteLength > options.maxBytes) throw new Error('too large');
    return { path: relative, bytes, size: bytes.byteLength, modifiedAt: file.modifiedAt };
  }
  async create(relative: string, content: string): Promise<TeamFileWrite> { this.put(relative, content); return { path: relative, size: content.length }; }
  async write(relative: string, content: string): Promise<TeamFileWrite> { this.put(relative, content); return { path: relative, size: content.length }; }
  async move(_from: string, to: string): Promise<{ path: string }> { return { path: to }; }
}

function definition(name: string, description: string, body = 'Body of ' + name, extra: string[] = []): string {
  return ['---', 'name: ' + name, 'description: ' + description, ...extra, '---', '', body].join('\n');
}

function ordinary(name: string, description: string, providerName: string): SkillProvider {
  return {
    name: providerName,
    list: async () => [{
      name,
      description,
      rank: 100,
      provider: providerName,
      source: 'project',
      invocation: { modelInvocable: true, userInvocable: true },
      locator: { description },
    } satisfies SkillCandidate],
    get: async (candidate) => ({ ...candidate, content: 'Ordinary ' + name }),
  };
}

interface ComposeOptions {
  readonly hubs?: Record<string, FakeStore>;
  readonly scopes?: Record<string, HubSkillScope | undefined>;
  readonly presets?: ReadonlyArray<{ readonly name: string; readonly provider: SkillProvider }>;
}

interface Built {
  readonly ctx: Context;
  readonly mounted: HubTeamSkills;
  readonly presetKey: ScopeKey;
  /** Run one step boundary for a mounted conversation. */
  readonly step: (agentKey: ScopeKey, sessionId: string) => Promise<void>;
  /** How many native catalog-change notifications the registry announced. */
  readonly changes: () => number;
  /** Create one agent-like scope below the preset and mount the provider on it. */
  readonly mountAgent: (sessionId: string) => { key: ScopeKey; agent: object; dispose: () => Promise<void> };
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
      const store = hubs[hubId];
      if (store === undefined) return undefined;
      return { store, provider: 'local-folder', label: 'Local folder', address: '~/team' } satisfies TeamFileStoreResolution;
    },
    report: error => { throw error; },
  });
  const step = async (agentKey: ScopeKey, sessionId: string): Promise<void> => {
    const agent = { id: sessionId };
    const carrier = scopeTarget(agent, agentKey);
    const signal = new AbortController().signal;
    const waterfall = (ctx as unknown as { waterfall: (...args: unknown[]) => Promise<unknown> }).waterfall.bind(ctx);
    await waterfall(carrier, 'agent/pre-step', { agent, messages: [], signal }, async () => ({ kind: 'continue' }));
  };
  const mountAgent = (sessionId: string) => {
    const key = {};
    const scope = createScope(ctx, key, { parent: presetKey });
    const agent = { id: sessionId, ctx: scope.ctx };
    mounted.attach(agent);
    return { key, agent, dispose: async () => { await scope.dispose(); } };
  };
  return { ctx, mounted, presetKey, step, changes: () => changes, mountAgent };
}

function names(skills: ReadonlyArray<{ name: string; provider: string }>): string[] {
  return skills.map(skill => skill.name + '@' + skill.provider);
}

describe('Hub team skills through the native registry', () => {
  it('offers a Hub skill to the conversation that belongs to that Hub', async () => {
    const store = new FakeStore();
    store.put('skills/release-notes/SKILL.md', definition('release-notes', 'Write release notes', 'Draft them.'));
    const built = await compose({ hubs: { 'hub-a': store }, scopes: { 'session-1': { hubId: 'hub-a', via: 'card' } } });
    const agent = built.mountAgent('session-1');
    const listed = await built.ctx.skills.list({ scope: agent.key });
    expect(names(listed)).toEqual(['release-notes@' + HUB_SKILL_PROVIDER]);
    const loaded = await built.ctx.skills.get('release-notes', { scope: agent.key });
    expect(loaded?.content).toBe('Draft them.');
    expect(loaded?.resourceBase).toMatchObject({ kind: 'opaque' });
    if (loaded?.resourceBase?.kind === 'opaque') expect(loaded.resourceBase.description).toContain('skills/release-notes');
    expect(loaded?.resourceBase?.kind === 'opaque' ? loaded.resourceBase.description : '').toContain('read_team_file');
    expect(renderSkillContent(loaded!)).toContain('read_team_file');
    await agent.dispose();
  });

  it('never replaces an ordinary skill of the same name', async () => {
    const store = new FakeStore();
    store.put('skills/review/SKILL.md', definition('review', 'Team review'));
    const built = await compose({
      hubs: { 'hub-a': store },
      scopes: { 'session-1': { hubId: 'hub-a', via: 'card' } },
      presets: [{ name: 'project-skills', provider: ordinary('review', 'Project review', 'project-skills') }],
    });
    const agent = built.mountAgent('session-1');
    const listed = await built.ctx.skills.list({ scope: agent.key });
    expect(names(listed)).toEqual(['review@project-skills']);
    expect((await built.ctx.skills.get('review', { scope: agent.key }))?.provider).toBe('project-skills');
    await agent.dispose();
  });

  it('serves the current body on a load and refreshes the catalog at the next step', async () => {
    const store = new FakeStore();
    store.put('skills/review/SKILL.md', definition('review', 'First description', 'First body'));
    const built = await compose({ hubs: { 'hub-a': store }, scopes: { 'session-1': { hubId: 'hub-a', via: 'card' } } });
    const agent = built.mountAgent('session-1');
    expect(names(await built.ctx.skills.list({ scope: agent.key }))).toEqual(['review@' + HUB_SKILL_PROVIDER]);
    const before = built.changes();
    // A body-only edit is not catalog-relevant: the next step must not announce it.
    store.put('skills/review/SKILL.md', definition('review', 'First description', 'Second body'));
    await built.step(agent.key, 'session-1');
    expect(built.changes()).toBe(before);
    expect(names(await built.ctx.skills.list({ scope: agent.key }))).toEqual(['review@' + HUB_SKILL_PROVIDER]);
    expect((await built.ctx.skills.get('review', { scope: agent.key }))?.content).toBe('Second body');
    // A description edit is catalog-relevant: the next step announces it.
    store.put('skills/review/SKILL.md', definition('review', 'Second description', 'Second body'));
    await built.step(agent.key, 'session-1');
    expect(built.changes()).toBeGreaterThan(before);
    const refreshed = await built.ctx.skills.list({ scope: agent.key });
    expect(refreshed.map(skill => skill.description)).toEqual(['Second description']);
    await agent.dispose();
  });

  it('stops offering and loading a removed definition after the next step', async () => {
    const store = new FakeStore();
    store.put('skills/review/SKILL.md', definition('review', 'Review'));
    const built = await compose({ hubs: { 'hub-a': store }, scopes: { 'session-1': { hubId: 'hub-a', via: 'card' } } });
    const agent = built.mountAgent('session-1');
    expect(names(await built.ctx.skills.list({ scope: agent.key }))).toEqual(['review@' + HUB_SKILL_PROVIDER]);
    store.remove('skills/review/SKILL.md');
    expect(await built.ctx.skills.get('review', { scope: agent.key })).toBeUndefined();
    await built.step(agent.key, 'session-1');
    expect(await built.ctx.skills.list({ scope: agent.key })).toEqual([]);
    expect(await built.ctx.skills.get('review', { scope: agent.key })).toBeUndefined();
    await agent.dispose();
  });

  it('announces nothing while the observation is unchanged', async () => {
    const store = new FakeStore();
    store.put('skills/review/SKILL.md', definition('review', 'Review'));
    const built = await compose({ hubs: { 'hub-a': store }, scopes: { 'session-1': { hubId: 'hub-a', via: 'card' } } });
    const agent = built.mountAgent('session-1');
    await built.ctx.skills.list({ scope: agent.key });
    const before = built.changes();
    await built.step(agent.key, 'session-1');
    await built.step(agent.key, 'session-1');
    expect(built.changes()).toBe(before);
    await agent.dispose();
  });

  it('never serves one Hub\'s skills to a conversation of another Hub', async () => {
    const first = new FakeStore();
    first.put('skills/review/SKILL.md', definition('review', 'Hub A review'));
    const second = new FakeStore();
    second.put('skills/review/SKILL.md', definition('review', 'Hub B review'));
    second.put('skills/deploy/SKILL.md', definition('deploy', 'Hub B deploy'));
    const built = await compose({
      hubs: { 'hub-a': first, 'hub-b': second },
      scopes: { 'card-a': { hubId: 'hub-a', via: 'card' }, 'child-b': { hubId: 'hub-b', via: 'lineage' } },
    });
    const cardAgent = built.mountAgent('card-a');
    const childAgent = built.mountAgent('child-b');
    expect(names(await built.ctx.skills.list({ scope: cardAgent.key }))).toEqual(['review@' + HUB_SKILL_PROVIDER]);
    expect(names(await built.ctx.skills.list({ scope: childAgent.key }))).toEqual(['deploy@' + HUB_SKILL_PROVIDER, 'review@' + HUB_SKILL_PROVIDER]);
    expect((await built.ctx.skills.get('review', { scope: childAgent.key }))?.description).toBe('Hub B review');
    expect((await built.ctx.skills.get('deploy', { scope: cardAgent.key }))).toBeUndefined();
    await cardAgent.dispose();
    await childAgent.dispose();
  });

  it('contributes nothing to an unlinked or ambiguous conversation', async () => {
    const store = new FakeStore();
    store.put('skills/review/SKILL.md', definition('review', 'Review'));
    const built = await compose({ hubs: { 'hub-a': store }, scopes: { 'chat-1': undefined } });
    const agent = built.mountAgent('chat-1');
    expect(await built.ctx.skills.list({ scope: agent.key })).toEqual([]);
    expect(await built.ctx.skills.get('review', { scope: agent.key })).toBeUndefined();
    await agent.dispose();
  });

  it('carries the invocation switches the definition declared', async () => {
    const store = new FakeStore();
    store.put('skills/manual/SKILL.md', definition('manual', 'User-invoked only', 'Body', ['disable-model-invocation: true']));
    const built = await compose({ hubs: { 'hub-a': store }, scopes: { 'session-1': { hubId: 'hub-a', via: 'card' } } });
    const agent = built.mountAgent('session-1');
    const listed = await built.ctx.skills.list({ scope: agent.key });
    expect(listed[0]?.invocation).toEqual({ modelInvocable: false, userInvocable: true });
    await agent.dispose();
  });

  it('drops the provider when the conversation is released', async () => {
    const store = new FakeStore();
    store.put('skills/review/SKILL.md', definition('review', 'Review'));
    const built = await compose({ hubs: { 'hub-a': store }, scopes: { 'session-1': { hubId: 'hub-a', via: 'card' } } });
    const agent = built.mountAgent('session-1');
    expect(names(await built.ctx.skills.list({ scope: agent.key }))).toEqual(['review@' + HUB_SKILL_PROVIDER]);
    await built.mounted.release(agent.agent);
    expect(await built.ctx.skills.list({ scope: agent.key })).toEqual([]);
    await agent.dispose();
    expect(built.mounted.mountedCount()).toBe(0);
  });

  it('reflects an authored skill immediately after the host reports the write', async () => {
    const store = new FakeStore();
    const built = await compose({ hubs: { 'hub-a': store }, scopes: { 'session-1': { hubId: 'hub-a', via: 'card' } } });
    const agent = built.mountAgent('session-1');
    expect(await built.ctx.skills.list({ scope: agent.key })).toEqual([]);
    store.put('skills/fresh/SKILL.md', definition('fresh', 'Just authored'));
    built.mounted.refreshAll();
    expect(names(await built.ctx.skills.list({ scope: agent.key }))).toEqual(['fresh@' + HUB_SKILL_PROVIDER]);
    await agent.dispose();
  });

  it('hides an ineligible definition while the rest of the catalog still works', async () => {
    const store = new FakeStore();
    store.put('skills/broken/SKILL.md', 'no frontmatter');
    store.put('skills/mismatch/SKILL.md', definition('other', 'Declared another name'));
    store.put('skills/good/SKILL.md', definition('good', 'Healthy definition'));
    const built = await compose({
      hubs: { 'hub-a': store },
      scopes: { 'session-1': { hubId: 'hub-a', via: 'card' } },
      presets: [{ name: 'project-skills', provider: ordinary('native', 'Native skill', 'project-skills') }],
    });
    const agent = built.mountAgent('session-1');
    expect(names(await built.ctx.skills.list({ scope: agent.key }))).toEqual(['good@' + HUB_SKILL_PROVIDER, 'native@project-skills']);
    await agent.dispose();
  });
});
