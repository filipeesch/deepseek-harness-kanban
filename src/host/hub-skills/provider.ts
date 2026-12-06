/**
 * The native DSH skill provider a Hub publishes through Team Files.
 *
 * It contributes into the exact agent layer it is mounted in, and only to the
 * reader whose scope is that same agent: an inherited layer contributes
 * nothing to a different viewer, so one Hub's skills can never reach another
 * conversation. It excludes every name an ordinary provider already wins in
 * the ancestor or global view, so a Hub skill can never replace the native
 * winner. A change invalidates the native catalog, and an unchanged observation
 * adds no catalog message.
 *
 * @module
 */

import type {
  SkillCandidate,
  SkillDefinition,
  SkillLookupOptions,
  SkillProvider,
  SkillProviderControl,
  SkillProviderObservation,
  SkillResourceBase,
} from '@deepseek-ai/dsh-skill';
import { HUB_SKILL_PROVIDER, HUB_SKILL_RANK, HUB_SKILL_SOURCE } from './layout.js';
import { hubSkillResourceHint, type HubSkillEntry, type HubSkillSource } from './source.js';

/** What one mounted provider needs from its mount. */
export interface HubTeamSkillProviderOptions {
  /** The conversation-scoped source every lookup re-resolves through. */
  readonly source: HubSkillSource;
  /** The scope key of the agent this provider is mounted for. */
  readonly mountScope: unknown;
  /** Every name an ordinary provider wins in the ancestor and global view. */
  readonly inherited: (options: SkillLookupOptions) => Promise<ReadonlySet<string>>;
  /** Report a contained failure that must not reach other skills. */
  readonly report?: (error: unknown) => void;
}

/**
 * One conversation's Hub skill provider. Every lookup re-reads the local
 * binding, so a change between a step boundary and the catalog read is still
 * observed.
 */
export class HubTeamSkillProvider implements SkillProvider {
  readonly name = HUB_SKILL_PROVIDER;
  private control: SkillProviderControl | undefined;
  /** The signature the registry currently holds for this provider. */
  private published: string | undefined;

  constructor(private readonly options: HubTeamSkillProviderOptions) {}

  /**
   * Borrow the registration's lifecycle and invalidation capability.
   * @param control - the capability this exact registration owns.
   */
  bind(control: SkillProviderControl): void {
    this.control = control;
  }

  /**
   * Observe the current binding at the step boundary and invalidate the native
   * catalog only when the eligible catalog may have changed.
   */
  async refresh(): Promise<void> {
    try {
      const observation = await this.options.source.observe();
      if (this.published !== undefined && observation.signature !== this.published) this.control?.invalidate();
    } catch (error) {
      this.options.report?.(error);
    }
  }

  /**
   * The candidates this exact conversation may see, with ordinary winners
   * removed.
   * @param options - the registry's lookup context.
   * @returns the surviving candidates, or an incomplete observation when a
   *   precedence read failed and the list must not be cached.
   */
  async list(options: SkillLookupOptions): Promise<readonly SkillCandidate[] | SkillProviderObservation> {
    options.signal?.throwIfAborted();
    // An inherited layer is visible to descendant scopes. Only the agent this
    // provider was mounted for may read from it; an unverified reader gets
    // nothing rather than a best guess.
    if (!this.servesViewer(options)) return [];
    const observation = await this.options.source.observe(options);
    let inherited: ReadonlySet<string>;
    try {
      inherited = await this.options.inherited(options);
    } catch (error) {
      if (options.signal?.aborted === true) throw error;
      this.options.report?.(error);
      // An unverifiable precedence is not a licence to shadow: contribute
      // nothing and keep the result out of the registry cache.
      return { candidates: [], complete: false };
    }
    options.signal?.throwIfAborted();
    this.published = observation.signature;
    return observation.entries
      .filter(entry => !inherited.has(entry.name))
      .map(entry => this.candidate(entry, observation.hubId));
  }

  /**
   * Load the current bytes of one candidate. The name is re-resolved,
   * re-contained, and re-read, so a removed or rewritten definition is never
   * served from a catalog taken earlier in the conversation.
   * @param candidate - the winning candidate this provider returned.
   * @param options - the registry's lookup context.
   * @returns the definition, or undefined when it is no longer loadable.
   */
  async get(candidate: SkillCandidate, options: SkillLookupOptions): Promise<SkillDefinition | undefined> {
    if (!this.servesViewer(options)) return undefined;
    try {
      const loaded = await this.options.source.load(candidate.name, options);
      if (loaded === undefined) return undefined;
      return {
        name: loaded.skill.name,
        description: loaded.skill.description,
        ...(loaded.skill.whenToUse === undefined ? {} : { whenToUse: loaded.skill.whenToUse }),
        invocation: loaded.skill.invocation,
        source: HUB_SKILL_SOURCE,
        provider: HUB_SKILL_PROVIDER,
        resourceBase: resourceBase(loaded.hubId, loaded.directory, loaded.localDirectory),
        ...(loaded.skill.metadata === undefined ? {} : { metadata: loaded.skill.metadata }),
        content: loaded.skill.content,
      };
    } catch (error) {
      if (options.signal?.aborted === true) throw error;
      this.options.report?.(error);
      return undefined;
    }
  }

  /**
   * Whether the reader is the conversation this provider was mounted for. The
   * registry documents that providers receive the same view options object,
   * whose public `scope` names the viewing agent; a host that stops forwarding
   * it fails closed here instead of exposing another conversation's skills.
   */
  private servesViewer(options: SkillLookupOptions): boolean {
    const viewer = (options as { readonly scope?: unknown }).scope;
    return viewer !== undefined && viewer === this.options.mountScope;
  }

  private candidate(entry: HubSkillEntry, hubId: string | undefined): SkillCandidate {
    return {
      name: entry.name,
      description: entry.description,
      ...(entry.whenToUse === undefined ? {} : { whenToUse: entry.whenToUse }),
      invocation: entry.invocation,
      source: HUB_SKILL_SOURCE,
      provider: HUB_SKILL_PROVIDER,
      rank: HUB_SKILL_RANK,
      locator: { teamPath: entry.teamPath, ...(hubId === undefined ? {} : { hubId }) },
      resourceBase: resourceBase(hubId, entry.directory, entry.localDirectory),
      ...(entry.metadata === undefined ? {} : { metadata: entry.metadata }),
    };
  }
}

/** The resource hint advertised for one skill directory. */
function resourceBase(hubId: string | undefined, directory: string, localDirectory: string | undefined): SkillResourceBase {
  return {
    kind: 'opaque',
    description: hubSkillResourceHint(hubId ?? 'the Hub that owns this definition', directory, localDirectory),
  };
}
