import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import { SkillRegistry, type SkillCandidate, type SkillProvider } from '@deepseek-ai/dsh-skill';
import { createScope, scopeOf, type ScopeKey } from '@deepseek-ai/dsh-scope';
import { DirectoryTeamFileStore, TeamFileDirectory } from '../../src/host/sharing/team-file-directory.js';
import { HubTeamSkills } from '../../src/host/hub-skills/mount.js';
import { hubSkillEligibilityFingerprint, type HubSkillEligibilityFacts } from '../../src/host/hub-skills/eligibility.js';
import { HUB_SKILL_PROVIDER } from '../../src/host/hub-skills/layout.js';
import {
  resolveHubSkillScope,
  type HubSkillLineageFacts,
  type HubSkillScopePorts,
} from '../../src/host/hub-skill-scope.js';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function definition(name: string, description: string): string {
  return ['---', 'name: ' + name, 'description: ' + description, '---', '', 'Body of ' + name].join('\n');
}

function ordinary(name: string, description: string, providerName: string): SkillProvider {
  return {
    name: providerName,
    list: async () => [{
      name, description, rank: 100, provider: providerName, source: 'project',
      invocation: { modelInvocable: true, userInvocable: true },
      locator: { description },
    } satisfies SkillCandidate],
    get: async candidate => ({ ...candidate, content: 'Ordinary ' + name }),
  };
}

/** The mutable durable state the resolver reads, plus its derived fingerprint facts. */
interface DurableState {
  cards: Record<string, string>;
  lineage: Record<string, HubSkillLineageFacts>;
  workspaces: Array<{ id: string; sessionIds: string[] }>;
  hubs: Array<{ id: string; projects: Array<{ workspaceId?: string }> }>;
  tasks: Array<{ hubId: string; sessionIds: string[] }>;
}

function factsOf(state: DurableState): HubSkillEligibilityFacts {
  return {
    hubs: state.hubs.map(hub => ({ id: hub.id, projects: hub.projects.map(project => ({ ...(project.workspaceId === undefined ? {} : { workspaceId: project.workspaceId }) })) })),
    tasks: state.tasks.map(task => ({ hubId: task.hubId, sessionIds: [...task.sessionIds] })),
  };
}

describe('Hub skill eligibility fingerprint', () => {
  const base: HubSkillEligibilityFacts = {
    hubs: [
      { id: 'hub-a', projects: [{ workspaceId: 'w1' }, { workspaceId: 'w2' }] },
      { id: 'hub-b', projects: [] },
    ],
    tasks: [{ hubId: 'hub-a', sessionIds: ['s1', 's2'] }],
  };

  it('ignores order, duplicate projects, and unrelated facts', () => {
    const same: HubSkillEligibilityFacts = {
      hubs: [
        { id: 'hub-b', projects: [] },
        { id: 'hub-a', projects: [{ workspaceId: 'w2' }, { workspaceId: 'w1' }, { workspaceId: 'w1' }] },
      ],
      tasks: [{ hubId: 'hub-a', sessionIds: ['s2', 's1'] }],
    };
    expect(hubSkillEligibilityFingerprint(same)).toBe(hubSkillEligibilityFingerprint(base));
  });

  it('changes when a project link, a Hub, or a task session changes', () => {
    const linked = { ...base, hubs: [{ id: 'hub-a', projects: [{ workspaceId: 'w1' }, { workspaceId: 'w2' }, { workspaceId: 'w3' }] }, base.hubs[1]!] };
    expect(hubSkillEligibilityFingerprint(linked)).not.toBe(hubSkillEligibilityFingerprint(base));
    const addedHub = { ...base, hubs: [...base.hubs, { id: 'hub-c', projects: [{ workspaceId: 'w1' }] }] };
    expect(hubSkillEligibilityFingerprint(addedHub)).not.toBe(hubSkillEligibilityFingerprint(base));
    const reassigned = { ...base, tasks: [{ hubId: 'hub-b', sessionIds: ['s1', 's2'] }] };
    expect(hubSkillEligibilityFingerprint(reassigned)).not.toBe(hubSkillEligibilityFingerprint(base));
    const moreSessions = { ...base, tasks: [{ hubId: 'hub-a', sessionIds: ['s1', 's2', 's3'] }] };
    expect(hubSkillEligibilityFingerprint(moreSessions)).not.toBe(hubSkillEligibilityFingerprint(base));
  });
});

describe('Hub eligibility changes refresh a fresh native list', () => {
  type ScopeResult = Awaited<ReturnType<typeof resolveHubSkillScope>>;
  async function harness(options: {
    scope?: (sessionId: string, resolve: (sessionId: string) => Promise<ScopeResult>) => Promise<ScopeResult>;
  } = {}): Promise<{
    ctx: Context;
    mounted: HubTeamSkills;
    state: DurableState;
    changes: () => number;
    mountAgent: (sessionId: string) => { key: ScopeKey; agent: object; disposeScope: () => Promise<void> };
    cleanup: () => Promise<void>;
  }> {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'dsh-kanban-hub-eligibility-')));
    roots.push(root);
    const folder = path.join(root, 'team');
    await mkdir(path.join(folder, 'team-files', 'skills', 'release-notes'), { recursive: true });
    await writeFile(path.join(folder, 'team-files', 'skills', 'release-notes', 'SKILL.md'), definition('release-notes', 'Hub A release notes'), 'utf8');
    const state: DurableState = {
      cards: {},
      lineage: { 'chat-1': {}, 'card-1': {} },
      workspaces: [{ id: 'workspace-1', sessionIds: ['chat-1', 'card-1'] }],
      hubs: [{ id: 'hub-a', projects: [{ workspaceId: 'workspace-1' }] }],
      tasks: [{ hubId: 'hub-a', sessionIds: ['card-1'] }],
    };
    const ports: HubSkillScopePorts = {
      locator: { bySession: id => state.cards[id] === undefined ? undefined : { hubId: state.cards[id]! } },
      lineage: async id => state.lineage[id],
      workspaces: async () => state.workspaces,
      hubs: () => state.hubs,
    };
    const ctx = new Context();
    await ctx.plugin(SkillRegistry);
    let changes = 0;
    ctx.on('skills/change', () => { changes += 1; });
    const preset = createScope(ctx, { preset: true });
    const presetKey = scopeOf(preset.ctx) as ScopeKey;
    preset.ctx.inject(['skills'], child => { child.skills.registerProvider(() => ordinary('review', 'Project review skill', 'project-skills')); });
    const resolveScope = (sessionId: string) => resolveHubSkillScope(ports, sessionId);
    const mounted = new HubTeamSkills({
      scope: options.scope === undefined ? resolveScope : sessionId => options.scope!(sessionId, resolveScope),
      binding: hubId => hubId === 'hub-a'
        ? { store: new DirectoryTeamFileStore(new TeamFileDirectory(path.join(folder, 'team-files'))), provider: 'local-folder', label: 'Local folder', address: folder }
        : undefined,
      report: error => { throw error; },
    });
    const mountAgent = (sessionId: string) => {
      const key = {};
      const scope = createScope(ctx, key, { parent: presetKey });
      const agent = { id: sessionId, ctx: scope.ctx };
      mounted.attach(agent);
      return { key, agent, disposeScope: async () => { await scope.dispose(); } };
    };
    return { ctx, mounted, state, changes: () => changes, mountAgent, cleanup: async () => { await mounted.dispose(); } };
  }

  const names = (skills: ReadonlyArray<{ name: string; provider: string }>) => skills.map(skill => skill.name + '@' + skill.provider);

  it('drops the Hub offer when the same workspace becomes ambiguous, and restores it', async () => {
    const built = await harness();
    try {
      const chat = built.mountAgent('chat-1');
      const lookup = { scope: chat.key, cwd: '/work' };
      expect(names(await built.ctx.skills.list(lookup))).toEqual(['release-notes@' + HUB_SKILL_PROVIDER, 'review@project-skills']);
      const before = built.changes();
      // A second Hub links the same workspace: the ordinary chat is now ambiguous.
      built.state.hubs.push({ id: 'hub-b', projects: [{ workspaceId: 'workspace-1' }] });
      await built.mounted.observeEligibility(factsOf(built.state));
      expect(built.changes()).toBeGreaterThan(before);
      expect(names(await built.ctx.skills.list(lookup))).toEqual(['review@project-skills']);
      expect(await built.ctx.skills.get('release-notes', lookup)).toBeUndefined();
      // The first-round winner is unchanged.
      expect((await built.ctx.skills.get('review', lookup))?.provider).toBe('project-skills');
      // Restoring the unique link restores the offer.
      built.state.hubs.pop();
      await built.mounted.observeEligibility(factsOf(built.state));
      expect(names(await built.ctx.skills.list(lookup))).toEqual(['release-notes@' + HUB_SKILL_PROVIDER, 'review@project-skills']);
      // Repeating the same facts performs no invalidation.
      const settled = built.changes();
      await built.mounted.observeEligibility(factsOf(built.state));
      expect(built.changes()).toBe(settled);
    } finally {
      await built.cleanup();
    }
  });

  it('drops a card Hub offer when the task link is withdrawn, and keeps an unrelated edit quiet', async () => {
    const built = await harness();
    try {
      const card = built.mountAgent('card-1');
      const lookup = { scope: card.key, cwd: '/work' };
      expect(names(await built.ctx.skills.list(lookup))).toEqual(['release-notes@' + HUB_SKILL_PROVIDER, 'review@project-skills']);
      // Unrelated card edits produce identical facts.
      const quiet = built.changes();
      await built.mounted.observeEligibility({ ...factsOf(built.state), tasks: built.state.tasks.map(task => ({ ...task, sessionIds: [...task.sessionIds] })) });
      expect(built.changes()).toBe(quiet);
      // Withdraw the card's ownership and unlink its workspace: the conversation is
      // now unverifiable as card-owned and no longer uniquely linked.
      delete built.state.cards['card-1'];
      built.state.tasks = [];
      built.state.workspaces = [{ id: 'workspace-1', sessionIds: ['chat-1'] }];
      await built.mounted.observeEligibility(factsOf(built.state));
      expect(names(await built.ctx.skills.list(lookup))).toEqual(['review@project-skills']);
      expect(await built.ctx.skills.get('release-notes', lookup)).toBeUndefined();
    } finally {
      await built.cleanup();
    }
  });

  it('drops every per-agent record on release then scope disposal', async () => {
    const built = await harness();
    try {
      const mounted = built.mountAgent('chat-1');
      await built.mounted.observeEligibility(factsOf(built.state));
      expect(built.mounted.mountedCount()).toBe(1);
      expect(built.mounted.resolvedCount()).toBe(1);
      await built.mounted.release(mounted.agent);
      expect(built.mounted.mountedCount()).toBe(0);
      expect(built.mounted.resolvedCount()).toBe(0);
      await mounted.disposeScope();
      expect(built.mounted.mountedCount()).toBe(0);
      expect(built.mounted.resolvedCount()).toBe(0);
    } finally {
      await built.cleanup();
    }
  });

  it('drops every per-agent record when scope disposal precedes release', async () => {
    const built = await harness();
    try {
      const mounted = built.mountAgent('chat-1');
      await built.mounted.observeEligibility(factsOf(built.state));
      expect(built.mounted.resolvedCount()).toBe(1);
      await mounted.disposeScope();
      expect(built.mounted.mountedCount()).toBe(0);
      expect(built.mounted.resolvedCount()).toBe(0);
      await expect(built.mounted.release(mounted.agent)).resolves.toBeUndefined();
      expect(built.mounted.mountedCount()).toBe(0);
      expect(built.mounted.resolvedCount()).toBe(0);
    } finally {
      await built.cleanup();
    }
  });

  it('treats a repeated release as a no-op and clears a release before mount completes', async () => {
    const built = await harness();
    try {
      const first = built.mountAgent('chat-1');
      await built.mounted.observeEligibility(factsOf(built.state));
      await built.mounted.release(first.agent);
      await expect(built.mounted.release(first.agent)).resolves.toBeUndefined();
      expect(built.mounted.mountedCount()).toBe(0);
      expect(built.mounted.resolvedCount()).toBe(0);
      const second = built.mountAgent('chat-1');
      await built.mounted.release(second.agent);
      expect(built.mounted.mountedCount()).toBe(0);
      expect(built.mounted.resolvedCount()).toBe(0);
      await second.disposeScope();
    } finally {
      await built.cleanup();
    }
  });

  it('ends every attach/release cycle at zero after disposing many cycles', async () => {
    const built = await harness();
    try {
      for (let index = 0; index < 40; index += 1) {
        const mounted = built.mountAgent('chat-1');
        await built.ctx.skills.list({ scope: mounted.key, cwd: '/work' });
        expect(built.mounted.resolvedCount()).toBe(1);
        await built.mounted.release(mounted.agent);
        await mounted.disposeScope();
        expect(built.mounted.mountedCount()).toBe(0);
        expect(built.mounted.resolvedCount()).toBe(0);
      }
    } finally {
      await built.cleanup();
    }
  });


  it('awaits and passes when a scope lookup resolves while the agent is still mounted', async () => {
    const built = await harness();
    try {
      const mounted = built.mountAgent('chat-1');
      const lookup = { scope: mounted.key, cwd: '/work' };
      await built.ctx.skills.list(lookup);
      expect(built.mounted.resolvedCount()).toBe(1);
      await built.mounted.observeEligibility(factsOf(built.state));
      expect(built.mounted.resolvedCount()).toBe(1);
      const stable = built.changes();
      await built.mounted.observeEligibility(factsOf(built.state));
      expect(built.changes()).toBe(stable);
      built.state.workspaces = [];
      built.state.tasks = [];
      await built.mounted.observeEligibility(factsOf(built.state));
      expect(built.changes()).toBeGreaterThan(stable);
      expect(built.mounted.resolvedCount()).toBe(1);
    } finally {
      await built.cleanup();
    }
  });

  it('ignores an eligibility result that resolves after release', async () => {
    let releaseScope!: () => void;
    let scopeStarted!: () => void;
    const gate = new Promise<void>(resolve => { releaseScope = resolve; });
    const started = new Promise<void>(resolve => { scopeStarted = resolve; });
    const built = await harness({
      scope: async (sessionId, resolve) => {
        scopeStarted();
        await gate;
        return resolve(sessionId);
      },
    });
    try {
      const mounted = built.mountAgent('chat-1');
      const pass = built.mounted.observeEligibility(factsOf(built.state));
      await started;
      await built.mounted.release(mounted.agent);
      const afterRelease = built.changes();
      releaseScope();
      await pass;
      expect(built.mounted.mountedCount()).toBe(0);
      expect(built.mounted.resolvedCount()).toBe(0);
      expect(built.changes()).toBe(afterRelease);
    } finally {
      await built.cleanup();
    }
  });

  it('ignores a skill lookup result that resolves after release and scope disposal', async () => {
    let releaseScope!: () => void;
    let scopeStarted!: () => void;
    const gate = new Promise<void>(resolve => { releaseScope = resolve; });
    const started = new Promise<void>(resolve => { scopeStarted = resolve; });
    const built = await harness({
      scope: async (sessionId, resolve) => {
        scopeStarted();
        await gate;
        return resolve(sessionId);
      },
    });
    try {
      const mounted = built.mountAgent('chat-1');
      const listing = built.ctx.skills.list({ scope: mounted.key, cwd: '/work' }).catch(() => []);
      await started;
      await built.mounted.release(mounted.agent);
      await mounted.disposeScope();
      const afterDispose = built.changes();
      releaseScope();
      await listing;
      expect(built.mounted.mountedCount()).toBe(0);
      expect(built.mounted.resolvedCount()).toBe(0);
      expect(built.changes()).toBe(afterDispose);
    } finally {
      await built.cleanup();
    }
  });

});
