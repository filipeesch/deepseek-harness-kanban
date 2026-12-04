/**
 * Bounded, read-only discovery of Hub skills through the existing Team Files
 * binding. Discovery enumerates the reserved `skills/<name>/SKILL.md` entry
 * points and parses their frontmatter; a load re-reads the current bytes. It
 * never writes, creates, fetches, or executes anything, and a failure of one
 * Hub or one definition is isolated from every ordinary DSH skill.
 *
 * @module
 */

import { KanbanError } from '../../shared/errors.js';
import type { TeamFileEntry } from '../sharing/team-file-store.js';
import type { TeamFileStore, TeamFileStoreResolution } from '../sharing/team-file-store.js';
import { decodeTeamFileText } from '../team-files/text.js';
import { parseHubSkillDocument, type HubSkillInvocation, type ParsedHubSkill } from './frontmatter.js';
import {
  HUB_SKILL_MAX_DEFINITION_BYTES,
  HUB_SKILL_MAX_ENTRIES,
  hubSkillDefinitionPath,
  hubSkillDirectory,
  hubSkillEntryName,
} from './layout.js';

/** The Hub a conversation's skills are read from. */
export interface HubSkillScope {
  readonly hubId: string;
  /** Which evidence resolved the Hub. */
  readonly via: 'card' | 'lineage' | 'workspace';
}

/** One eligible definition as a catalog entry. */
export interface HubSkillEntry {
  readonly name: string;
  readonly description: string;
  readonly whenToUse?: string;
  readonly invocation: HubSkillInvocation;
  readonly metadata?: Readonly<Record<string, unknown>>;
  /** The definition path, relative to the Hub's team files directory. */
  readonly teamPath: string;
  /** The skill directory, relative to the Hub's team files directory. */
  readonly directory: string;
  /** The entry's own version, from its listing record. */
  readonly version: string;
}

/** One complete observation of the Hub's eligible skills. */
export interface HubSkillObservation {
  /** Sorted eligible entries. */
  readonly entries: readonly HubSkillEntry[];
  /** A stable value that changes whenever the eligible source, names, or definitions may have. */
  readonly signature: string;
  /** The Hub and binding the observation was read from, when one applied. */
  readonly hubId?: string;
  /** Why the observation holds no skills, when a Hub would otherwise contribute. */
  readonly unavailable?: string;
}

/** One loaded definition, with the Hub and binding that served it. */
export interface LoadedHubSkill {
  readonly skill: ParsedHubSkill;
  readonly hubId: string;
  readonly teamPath: string;
  readonly directory: string;
}

/** The source facts a Hub skill is read through. */
export interface HubSkillSourceOptions {
  /** The conversation whose Hub membership selects the source. */
  readonly sessionId: string;
  /** Resolve the Hub the conversation belongs to; undefined contributes nothing. */
  readonly scope: (sessionId: string) => Promise<HubSkillScope | undefined>;
  /** Resolve a Hub's team files binding; absent when the Hub cannot serve team files. */
  readonly binding: (hubId: string) => TeamFileStoreResolution | undefined;
  /** Report a contained storage or parse failure. */
  readonly report?: (error: unknown) => void;
}

/** A parsed definition cached by its exact listing record. */
interface CachedDefinition {
  readonly version: string;
  readonly parsed: ParsedHubSkill;
}

/**
 * Read one conversation's Hub skills. Every lookup re-resolves the Hub and its
 * binding, so a disconnect, a rebind, or a lost workspace membership is
 * reflected instead of served from a stale source.
 */
export class HubSkillSource {
  /** Parsed definitions keyed by team-file path, reused only while their version is unchanged. */
  private readonly parsed = new Map<string, CachedDefinition>();
  /** The store of the binding last resolved, reused while the same address still answers. */
  private cached: { readonly identity: string; readonly resolution: TeamFileStoreResolution } | undefined;

  constructor(private readonly options: HubSkillSourceOptions) {}

  /** Observe every eligible definition without loading bodies. */
  async observe(options: { readonly signal?: AbortSignal | undefined } = {}): Promise<HubSkillObservation> {
    const target = await this.target(options.signal);
    if (target === undefined) return { entries: [], signature: 'none' };
    const { hubId, resolution } = target;
    const base = hubId + '|' + resolution.provider + '|' + resolution.address;
    let listed: readonly TeamFileEntry[];
    try {
      listed = await resolution.store.list();
    } catch (error) {
      if (options.signal?.aborted === true) throw error;
      this.options.report?.(error);
      return { entries: [], signature: base + '|unavailable:' + errorCode(error), hubId, unavailable: errorCode(error) };
    }
    options.signal?.throwIfAborted();
    const candidates = listed
      .map(entry => ({ entry, name: hubSkillEntryName(entry.path) }))
      .filter((candidate): candidate is { entry: TeamFileEntry; name: string } => candidate.name !== undefined)
      .sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)
      .slice(0, HUB_SKILL_MAX_ENTRIES);
    const entries: HubSkillEntry[] = [];
    for (const candidate of candidates) {
      options.signal?.throwIfAborted();
      const version = versionKey(candidate.entry);
      const parsed = await this.definition(resolution.store, candidate.name, version, options.signal);
      if (parsed === undefined) continue;
      entries.push({
        name: parsed.name,
        description: parsed.description,
        ...(parsed.whenToUse === undefined ? {} : { whenToUse: parsed.whenToUse }),
        invocation: parsed.invocation,
        ...(parsed.metadata === undefined ? {} : { metadata: parsed.metadata }),
        teamPath: hubSkillDefinitionPath(candidate.name),
        directory: hubSkillDirectory(candidate.name),
        version,
      });
    }
    return {
      entries,
      // Only catalog-relevant facts participate: a body-only edit re-parses the
      // file but announces nothing, because the visible model catalog is unchanged.
      signature: base + '\n' + entries.map(entry => catalogKey(entry)).join('\n'),
      hubId,
    };
  }

  /**
   * Load one name from the current bytes. A definition that was removed, became
   * ineligible, or no longer matches its directory is not loadable.
   */
  async load(name: string, options: { readonly signal?: AbortSignal | undefined } = {}): Promise<LoadedHubSkill | undefined> {
    const target = await this.target(options.signal);
    if (target === undefined) return undefined;
    const teamPath = hubSkillDefinitionPath(name);
    const parsed = await this.read(
      target.resolution.store,
      name,
      teamPath,
      'current',
      options.signal,
      false,
    );
    if (parsed === undefined) return undefined;
    return { skill: parsed, hubId: target.hubId, teamPath, directory: hubSkillDirectory(name) };
  }

  /** The conversation's current Hub and readable binding, when both resolve. */
  private async target(signal?: AbortSignal): Promise<{ hubId: string; resolution: TeamFileStoreResolution } | undefined> {
    signal?.throwIfAborted();
    let scope: HubSkillScope | undefined;
    try {
      scope = await this.options.scope(this.options.sessionId);
    } catch (error) {
      if (signal?.aborted === true) throw error;
      this.options.report?.(error);
      return undefined;
    }
    signal?.throwIfAborted();
    if (scope === undefined) return undefined;
    let resolved: TeamFileStoreResolution | undefined;
    try {
      resolved = this.options.binding(scope.hubId);
    } catch (error) {
      this.options.report?.(error);
      return undefined;
    }
    if (resolved === undefined) {
      this.cached = undefined;
      return undefined;
    }
    // Reuse the store while the binding still names the same address: a fresh
    // store per lookup would re-establish a managed clone on every step.
    const identity = scope.hubId + '|' + resolved.provider + '|' + resolved.address;
    if (this.cached?.identity !== identity) this.cached = { identity, resolution: resolved };
    return { hubId: scope.hubId, resolution: this.cached.resolution };
  }

  /** Read one definition, reusing a parse only while its listing record is unchanged. */
  private async definition(
    store: TeamFileStore,
    name: string,
    version: string,
    signal: AbortSignal | undefined,
  ): Promise<ParsedHubSkill | undefined> {
    const teamPath = hubSkillDefinitionPath(name);
    const cached = this.parsed.get(teamPath);
    if (cached !== undefined && cached.version === version && cached.parsed.name === name) return cached.parsed;
    return await this.read(store, name, teamPath, version, signal, true);
  }

  /**
   * One bounded UTF-8 read and parse. A missing, oversized, non-text, or invalid
   * definition is ineligible; it is never an instruction to look elsewhere.
   */
  private async read(
    store: TeamFileStore,
    name: string,
    teamPath: string,
    version: string,
    signal: AbortSignal | undefined,
    cache: boolean,
  ): Promise<ParsedHubSkill | undefined> {
    signal?.throwIfAborted();
    let file;
    try {
      file = await store.read(teamPath, { maxBytes: HUB_SKILL_MAX_DEFINITION_BYTES });
    } catch (error) {
      if (signal?.aborted === true) throw error;
      if (error instanceof KanbanError && (error.code === 'TEAM_FILE_TOO_LARGE' || error.code === 'TEAM_FILE_BINARY')) return undefined;
      this.options.report?.(error);
      return undefined;
    }
    if (file === null) return undefined;
    let text: string;
    try {
      text = decodeTeamFileText(file.bytes, teamPath);
    } catch {
      return undefined;
    }
    const parsed = parseHubSkillDocument(text);
    if (!parsed.ok) return undefined;
    if (parsed.skill.name !== name) return undefined;
    if (cache) this.remember(teamPath, version, parsed.skill);
    return parsed.skill;
  }

  /** Retain one parsed definition, dropping entries a replaced listing can no longer name. */
  private remember(teamPath: string, version: string, parsed: ParsedHubSkill): void {
    this.parsed.set(teamPath, { version, parsed });
    if (this.parsed.size > HUB_SKILL_MAX_ENTRIES * 2) {
      const oldest = this.parsed.keys().next();
      if (!oldest.done) this.parsed.delete(oldest.value);
    }
  }
}

/** The listing record a definition's parse is valid for. */
function versionKey(entry: TeamFileEntry): string {
  return entry.size + ':' + entry.modifiedAt;
}

/** The catalog-relevant facts of one entry; the body and resources are not part of it. */
function catalogKey(entry: HubSkillEntry): string {
  return [
    entry.teamPath,
    entry.name,
    entry.description,
    entry.whenToUse ?? '',
    entry.invocation.modelInvocable ? 'model' : 'no-model',
    entry.invocation.userInvocable ? 'user' : 'no-user',
    entry.metadata === undefined ? '' : JSON.stringify(entry.metadata),
  ].join('|');
}

function errorCode(error: unknown): string {
  return error instanceof KanbanError ? error.code : 'TEAM_FILES_UNAVAILABLE';
}

/**
 * The native resource hint for one Hub skill directory. It names the Team Files
 * relative location and the Hub an ordinary chat must address explicitly, and
 * it never claims the local folder is reachable under a sandbox that denies it.
 * @param hubId - the Hub that owns the definition.
 * @param directory - the skill directory relative to the team files directory.
 * @returns the opaque native resource base description.
 */
export function hubSkillResourceHint(hubId: string, directory: string): string {
  return 'Hub team files folder "' + directory + '" in Hub ' + hubId + '.'
    + ' Read a resource with the read_team_file tool, passing hub_id "' + hubId + '" and the path relative to the team files directory'
    + ' (for example "' + directory + '/scripts/check.sh").'
    + " The Hub's local copy is also readable with the ordinary file tools when the acting policy allows that path.";
}
