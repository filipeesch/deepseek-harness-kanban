/**
 * Mount and dispose one Hub skill provider per live conversation agent.
 *
 * The provider is registered through the agent's own DSH context, so it lands in
 * that agent's skill layer, sees only that conversation's events, and is
 * disposed with the conversation. Mounts are keyed by the agent itself, so a
 * resumed session receives a provider for its current agent while a replaced
 * agent is released with the agent that owned it. The step boundary re-observes
 * the local binding and invalidates the native catalog only when the eligible
 * catalog may have changed.
 *
 * @module
 */

import type { Context, Fiber } from '@deepseek-ai/cordis';
import type { SkillProviderControl, SkillLookupOptions } from '@deepseek-ai/dsh-skill';
import { scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope';
import { HubTeamSkillProvider } from './provider.js';
import { HUB_SKILL_PROVIDER } from './layout.js';
import { HubSkillSource, type HubSkillScope } from './source.js';
import { HubSkillWatchers } from './watchers.js';
import { hubSkillEligibilityFingerprint, type HubSkillEligibilityFacts } from './eligibility.js';
import type { TeamFileStoreResolution } from '../sharing/team-file-store.js';

/** The minimal agent surface a mount needs; the host Agent satisfies it. */
export interface HubTeamSkillAgent {
  readonly id: unknown;
  readonly ctx: Context;
}

/** The conversation-scoped facts a mount resolves through. */
export interface HubTeamSkillsOptions {
  /** Resolve the Hub a conversation belongs to; undefined contributes nothing. */
  readonly scope: (sessionId: string) => Promise<HubSkillScope | undefined>;
  /** Resolve a Hub's team files binding; absent when it cannot serve team files. */
  readonly binding: (hubId: string) => TeamFileStoreResolution | undefined;
  /** Report a contained failure. */
  readonly report?: (error: unknown) => void;
}

/** One mounted provider and the plugin's handle on it. */
interface MountedProvider {
  readonly sessionId: string;
  fiber?: Fiber;
  control?: SkillProviderControl;
  /** Set by release() and scope cleanup so in-flight resolutions cannot write back. */
  released: boolean;
}

/**
 * Own the per-agent Hub skill providers of one plugin instance.
 *
 * It never creates an eligibility decision of its own: every lookup asks the
 * host adapters, and an unresolvable conversation contributes nothing.
 */
export class HubTeamSkills {
  /** The mounts of this plugin instance, keyed by the agent that owns each one. */
  private readonly mounted = new Map<object, MountedProvider>();
  /** Local binding watchers shared by every mount that reads the same location. */
  private readonly watchers: HubSkillWatchers;
  /** The Hub each mounted conversation last resolved to, keyed by its agent. */
  private readonly resolvedHubs = new Map<object, string | undefined>();
  /** The eligibility fingerprint last observed, so unrelated edits do not invalidate. */
  private eligibility: string | undefined;
  /** Serializes eligibility passes so two durable changes cannot interleave. */
  private eligibilityTail: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(private readonly options: HubTeamSkillsOptions) {
    this.watchers = new HubSkillWatchers(() => { this.refreshAll(); }, options.report);
  }

  /**
   * Mount the provider for one agent. It is a no-op for an agent that already
   * has a mount and for a disposed service; a mounting failure is reported and
   * never escapes into host agent creation.
   * @param agent - the created agent, with its conversation-scoped context.
   */
  attach(agent: HubTeamSkillAgent): void {
    if (this.disposed) return;
    const agentKey = agent as object;
    if (this.mounted.has(agentKey)) return;
    // A contribution must belong to one conversation. An unscoped agent context
    // would file it into every conversation's catalog, so it is left alone.
    if (scopeOf(agent.ctx) === undefined) return;
    const sessionId = String(agent.id);
    // Own the mount record before mounting so every callback closes over one identity
    // and a release can mark it released even while mount registration is pending.
    const mounted: MountedProvider = { sessionId, released: false };
    this.mounted.set(agentKey, mounted);
    try {
      const fiber = agent.ctx.inject(['skills'], (child) => {
        if (mounted.released || this.disposed) return;
        try {
          this.mount(agentKey, mounted, sessionId, child, agent.ctx);
        } catch (error) {
          this.options.report?.(error);
        }
      });
      if (mounted.released) {
        // A release won the race with mount completion; tear down the fiber too.
        void Promise.resolve(fiber.dispose()).catch((error: unknown) => { this.options.report?.(error); });
      } else {
        mounted.fiber = fiber;
      }
    } catch (error) {
      mounted.released = true;
      if (this.mounted.get(agentKey) === mounted) this.mounted.delete(agentKey);
      this.resolvedHubs.delete(agentKey);
      this.options.report?.(error);
    }
  }

  /**
   * Release one agent's provider. The host calls this when the agent is
   * disposed; releasing an unknown agent is a no-op.
   * @param agent - the disposed agent that owned the mount.
   */
  async release(agent: object): Promise<void> {
    // Drop every per-agent record before any early return: a mount torn down by its
    // own scope first must still not leave the resolved Hub or the agent reachable.
    const mounted = this.mounted.get(agent);
    this.mounted.delete(agent);
    this.resolvedHubs.delete(agent);
    if (mounted === undefined) return;
    mounted.released = true;
    if (mounted.fiber === undefined) return;
    try {
      await mounted.fiber.dispose();
    } catch (error) {
      this.options.report?.(error);
    }
  }

  /**
   * Invalidate the catalogs whose Hub eligibility a durable Kanban change
   * altered. The fingerprint covers only the facts the resolver reads, so an
   * unrelated card or board edit performs no invalidation, and only a
   * conversation whose resolved Hub actually changed is invalidated.
   * @param facts - the current Hubs and task ownership.
   * @returns a promise that settles after every affected catalog was invalidated.
   */
  observeEligibility(facts: HubSkillEligibilityFacts): Promise<void> {
    this.eligibilityTail = this.eligibilityTail
      .then(async () => { await this.applyEligibility(facts); })
      .catch((error: unknown) => { this.options.report?.(error); });
    return this.eligibilityTail;
  }

  /** Invalidate every mounted catalog, for a local Team Files write the host applied. */
  refreshAll(): void {
    for (const mounted of this.mounted.values()) {
      try {
        mounted.control?.invalidate();
      } catch (error) {
        this.options.report?.(error);
      }
    }
  }

  /** Release every mount this plugin instance owns. */
  async dispose(): Promise<void> {
    this.disposed = true;
    for (const agent of [...this.mounted.keys()]) await this.release(agent);
    this.mounted.clear();
    this.resolvedHubs.clear();
    this.watchers.dispose();
  }

  /** How many conversations this instance currently serves. */
  mountedCount(): number {
    return this.mounted.size;
  }

  /** How many per-agent Hub resolutions this instance currently retains. */
  resolvedCount(): number {
    return this.resolvedHubs.size;
  }

  /** One serialized eligibility pass. */
  private async applyEligibility(facts: HubSkillEligibilityFacts): Promise<void> {
    if (this.disposed) return;
    const fingerprint = hubSkillEligibilityFingerprint(facts);
    if (fingerprint === this.eligibility) return;
    this.eligibility = fingerprint;
    for (const [agentKey, mounted] of [...this.mounted]) {
      if (this.mounted.get(agentKey) !== mounted) continue;
      let hubId: string | undefined;
      try {
        hubId = (await this.options.scope(mounted.sessionId))?.hubId;
      } catch (error) {
        this.options.report?.(error);
        continue;
      }
      if (this.disposed || mounted.released || this.mounted.get(agentKey) !== mounted) continue;
      if (hubId === this.resolvedHubs.get(agentKey)) continue;
      this.resolvedHubs.set(agentKey, hubId);
      try {
        mounted.control?.invalidate();
      } catch (error) {
        this.options.report?.(error);
      }
    }
  }

  private mount(agentKey: object, mounted: MountedProvider, sessionId: string, child: Context, agentContext: Context): void {
    const mountScope = scopeOf(agentContext);
    const source = new HubSkillSource({
      sessionId,
      scope: this.options.scope,
      binding: this.options.binding,
      observed: root => { this.watchers.observe(root); },
      resolved: hubId => {
        // A lookup that finishes after release or scope cleanup must not write back.
        if (this.disposed || mounted.released || this.mounted.get(agentKey) !== mounted) return;
        this.resolvedHubs.set(agentKey, hubId);
      },
      ...(this.options.report === undefined ? {} : { report: this.options.report }),
    });
    const provider = new HubTeamSkillProvider({
      source,
      mountScope,
      inherited: options => this.inheritedNames(child, agentContext, options),
      ...(this.options.report === undefined ? {} : { report: this.options.report }),
    });
    child.skills.registerProvider((control: SkillProviderControl) => {
      provider.bind(control);
      if (!mounted.released && this.mounted.get(agentKey) === mounted) mounted.control = control;
      return provider;
    });
    child.on('agent/pre-step', async (_payload, next) => {
      await provider.refresh();
      return next();
    });
    child.effect(() => () => {
      mounted.released = true;
      if (this.mounted.get(agentKey) === mounted) {
        this.mounted.delete(agentKey);
        this.resolvedHubs.delete(agentKey);
      }
    }, 'kanban.hubSkills.mount');
  }

  /**
   * The names an ordinary provider already wins for this conversation. It reads
   * the registry at the mount's parent scope, so the current provider is never
   * re-entered and a Hub skill can never shadow an ancestor layer.
   */
  private async inheritedNames(
    child: Context,
    agentContext: Context,
    options: SkillLookupOptions,
  ): Promise<ReadonlySet<string>> {
    const mountScope = scopeOf(agentContext);
    const parent = mountScope === undefined ? undefined : scopeParentOf(mountScope);
    const snapshot = await child.skills.snapshot({
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(parent === undefined ? {} : { scope: parent }),
    });
    return new Set(snapshot.skills.filter(skill => skill.provider !== HUB_SKILL_PROVIDER).map(skill => skill.name));
  }
}
