/**
 * Bounded, read-only discovery of Hub skills through the existing Team Files
 * binding.
 *
 * Discovery reads the binding's already-local copy only: it never prepares a
 * checkout, fetches, writes, or executes. It enumerates the reserved
 * `skills/<name>/SKILL.md` entry points, re-reads every definition on every
 * observation, and applies the containment rules of the local view, so a
 * same-size edit or a replacement binding always yields current metadata. A
 * failure of one Hub or one definition is isolated from every ordinary DSH
 * skill.
 *
 * @module
 */

import { KanbanError } from '../../shared/errors.js';
import type { TeamFileStoreResolution } from '../sharing/team-file-store.js';
import { readLocalHubSkill, readLocalHubSkills, type LocalHubSkillFile } from './directory.js';
import { parseHubSkillDocument, type HubSkillInvocation, type ParsedHubSkill } from './frontmatter.js';
import { hubSkillDirectory, hubSkillDefinitionPath } from './layout.js';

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
  /** The canonical absolute skill directory on this machine. */
  readonly localDirectory: string;
}

/** One complete observation of the Hub's eligible skills. */
export interface HubSkillObservation {
  /** Sorted eligible entries. */
  readonly entries: readonly HubSkillEntry[];
  /** A stable value that changes whenever the visible catalog may have. */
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
  /** The canonical absolute skill directory on this machine. */
  readonly localDirectory: string;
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
  /** Report the local directory an observation read, so its changes can be watched. */
  readonly observed?: (root: string | undefined) => void;
  /** Report the Hub the conversation currently resolves to, so a link change can invalidate it. */
  readonly resolved?: (hubId: string | undefined) => void;
}

/** One resolved binding with the local directory its content already occupies. */
interface SkillTarget {
  readonly hubId: string;
  readonly resolution: TeamFileStoreResolution;
  /** A stable identity of the binding the bytes came from. */
  readonly identity: string;
  /** The lexical team files directory on this machine. */
  readonly root: string;
}

/**
 * Read one conversation's Hub skills. Every lookup re-resolves the Hub, its
 * binding, and the local copy, so a disconnect, a rebind, or a lost workspace
 * membership is reflected instead of served from a stale source.
 */
export class HubSkillSource {
  /** The binding last resolved, reused only while the same local address answers. */
  private cached: { readonly identity: string; readonly resolution: TeamFileStoreResolution } | undefined;

  constructor(private readonly options: HubSkillSourceOptions) {}

  /** Observe every eligible definition from the current local bytes. */
  async observe(options: { readonly signal?: AbortSignal | undefined } = {}): Promise<HubSkillObservation> {
    const target = await this.target(options.signal);
    if (target === undefined) return { entries: [], signature: 'none' };
    let files;
    try {
      files = await readLocalHubSkills(target.root, options);
      this.options.observed?.(target.root);
    } catch (error) {
      if (options.signal?.aborted === true) throw error;
      this.options.report?.(error);
      return { entries: [], signature: target.identity + '|unavailable:' + errorCode(error), hubId: target.hubId, unavailable: errorCode(error) };
    }
    const entries: HubSkillEntry[] = [];
    for (const file of files.files) {
      options.signal?.throwIfAborted();
      const parsed = parseHubSkillDocument(file.text);
      if (!parsed.ok || parsed.skill.name !== file.name) continue;
      entries.push(entryOf(file, parsed.skill));
    }
    return {
      entries,
      // Only catalog-relevant facts participate: a body-only edit re-reads the
      // file but announces nothing, because the visible model catalog is unchanged.
      signature: target.identity + '\n' + entries.map(entry => catalogKey(entry)).join('\n'),
      hubId: target.hubId,
    };
  }

  /**
   * Load one name from the current bytes. A definition that was removed, became
   * ineligible, or no longer matches its directory is not loadable.
   */
  async load(name: string, options: { readonly signal?: AbortSignal | undefined } = {}): Promise<LoadedHubSkill | undefined> {
    const target = await this.target(options.signal);
    if (target === undefined) return undefined;
    let file: LocalHubSkillFile | undefined;
    try {
      file = await readLocalHubSkill(target.root, name, options);
      this.options.observed?.(target.root);
    } catch (error) {
      if (options.signal?.aborted === true) throw error;
      this.options.report?.(error);
      return undefined;
    }
    if (file === undefined) return undefined;
    const parsed = parseHubSkillDocument(file.text);
    if (!parsed.ok || parsed.skill.name !== name) return undefined;
    return { skill: parsed.skill, hubId: target.hubId, teamPath: hubSkillDefinitionPath(name), directory: hubSkillDirectory(name), localDirectory: file.directory };
  }

  /** The conversation's current Hub and locally available binding, when both resolve. */
  private async target(signal?: AbortSignal): Promise<SkillTarget | undefined> {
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
    if (scope === undefined) {
      this.options.resolved?.(undefined);
      return undefined;
    }
    this.options.resolved?.(scope.hubId);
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
    const store = this.cached.resolution.store;
    if (store.localRoot === undefined) return undefined;
    let root: string | undefined;
    try {
      root = await store.localRoot();
    } catch (error) {
      this.options.report?.(error);
      return undefined;
    }
    signal?.throwIfAborted();
    if (root === undefined) return undefined;
    return { hubId: scope.hubId, resolution: this.cached.resolution, identity, root };
  }
}

function entryOf(file: LocalHubSkillFile, skill: ParsedHubSkill): HubSkillEntry {
  return {
    name: skill.name,
    description: skill.description,
    ...(skill.whenToUse === undefined ? {} : { whenToUse: skill.whenToUse }),
    invocation: skill.invocation,
    ...(skill.metadata === undefined ? {} : { metadata: skill.metadata }),
    teamPath: hubSkillDefinitionPath(skill.name),
    directory: hubSkillDirectory(skill.name),
    localDirectory: file.directory,
  };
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
 * The native resource hint for one Hub skill directory. It names the verified
 * local directory an ordinary tool can read or execute, and the Team Files
 * relative location plus the Hub an ordinary chat must address explicitly. It
 * never claims access the acting policy does not grant.
 * @param hubId - the Hub that owns the definition.
 * @param directory - the skill directory relative to the team files directory.
 * @param localDirectory - the canonical absolute skill directory, when it is local.
 * @returns the opaque native resource base description.
 */
export function hubSkillResourceHint(hubId: string, directory: string, localDirectory: string | undefined): string {
  const lines = [
    'Hub team files folder "' + directory + '" in Hub ' + hubId + '.',
    ...(localDirectory === undefined
      ? []
      : ['Local directory for this skill: ' + localDirectory + '. Resolve relative paths against it and use the ordinary file and execution tools when the acting policy allows that path.']),
    'Read a resource with the read_team_file tool, passing hub_id "' + hubId + '" and the path relative to the team files directory'
      + ' (for example "' + directory + '/scripts/check.sh").',
  ];
  return lines.join(' ');
}
