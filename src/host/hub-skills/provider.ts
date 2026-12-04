/**
 * The native DSH skill provider a Hub publishes through Team Files.
 *
 * It contributes into the exact agent layer it is mounted in, then excludes
 * every name an ordinary provider already wins in the ancestor or global view,
 * so a Hub skill can never replace the native winner. Discovery is observed at
 * the lookup boundary: a change invalidates the native catalog, and an
 * unchanged observation adds no catalog message.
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
import { hubSkillResourceHint, type HubSkillEntry, type HubSkillObservation, type HubSkillSource } from './source.js';

/** What one mounted provider needs from its mount. */
export interface HubTeamSkillProviderOptions {
  /** The conversation-scoped source every lookup re-resolves through. */
  readonly source: HubSkillSource;
  /** Every name an ordinary provider wins in the ancestor and global view. */
  readonly inherited: (options: SkillLookupOptions) => Promise<ReadonlySet<string>>;
  /** Report a contained failure that must not reach other skills. */
  readonly report?: (error: unknown) => void;
}

/**
 * One conversation's Hub skill provider. Discovery results are shared between
 * the lookup boundary check and the immediately following catalog read, so one
 * step never lists the binding twice.
 */
export class HubTeamSkillProvider implements SkillProvider {
  readonly name = HUB_SKILL_PROVIDER;
  private control: SkillProviderControl | undefined;
  /** An observation taken by the current step's boundary check, reused once. */
  private pending: HubSkillObservation | undefined;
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
   * catalog only when the eligible source may have changed.
   */
  async refresh(): Promise<void> {
    try {
      const observation = await this.options.source.observe();
      this.pending = observation;
      if (this.published !== undefined && observation.signature !== this.published) this.control?.invalidate();
    } catch (error) {
      this.options.report?.(error);
    }
  }

  /**
   * The candidates this conversation may see, with ordinary winners removed.
   * @param options - the registry's lookup context.
   * @returns the surviving candidates, or an incomplete observation when a
   *   precedence read failed and the list must not be cached.
   */
  async list(options: SkillLookupOptions): Promise<readonly SkillCandidate[] | SkillProviderObservation> {
    options.signal?.throwIfAborted();
    const observation = this.pending ?? await this.options.source.observe(options);
    this.pending = undefined;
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
   * Load the current bytes of one candidate. The name is re-resolved and
   * re-read, so a removed or rewritten definition is never served from a
   * catalog taken earlier in the conversation.
   * @param candidate - the winning candidate this provider returned.
   * @param options - the registry's lookup context.
   * @returns the definition, or undefined when it is no longer loadable.
   */
  async get(candidate: SkillCandidate, options: SkillLookupOptions): Promise<SkillDefinition | undefined> {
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
        resourceBase: resourceBase(loaded.hubId, loaded.directory),
        ...(loaded.skill.metadata === undefined ? {} : { metadata: loaded.skill.metadata }),
        content: loaded.skill.content,
      };
    } catch (error) {
      if (options.signal?.aborted === true) throw error;
      this.options.report?.(error);
      return undefined;
    }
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
      resourceBase: resourceBase(hubId, entry.directory),
      ...(entry.metadata === undefined ? {} : { metadata: entry.metadata }),
    };
  }
}

/** The resource hint advertised for one skill directory. */
function resourceBase(hubId: string | undefined, directory: string): SkillResourceBase {
  return {
    kind: 'opaque',
    description: hubSkillResourceHint(hubId ?? 'the Hub that owns this definition', directory),
  };
}
