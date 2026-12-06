/**
 * The read-only local view a Hub's skills are discovered through.
 *
 * It reads only the reserved `skills/` tree and only `SKILL.md` definitions,
 * validates every component at the filesystem boundary, and refuses a skill
 * whose directory or definition is redirected. Nothing here writes, prepares a
 * checkout, fetches, or executes, and an absent local copy contributes nothing.
 *
 * @module
 */

import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { KanbanError } from '../../shared/errors.js';
import { TeamFileRoot } from '../team-files/root.js';
import { decodeTeamFileText } from '../team-files/text.js';
import {
  HUB_SKILL_DEFINITION,
  HUB_SKILL_MAX_DEFINITION_BYTES,
  HUB_SKILL_MAX_ENTRIES,
  HUB_SKILLS_DIRECTORY,
  isHubSkillName,
} from './layout.js';

/** One definition read from the local copy of a binding. */
export interface LocalHubSkillFile {
  readonly name: string;
  /** The canonical absolute skill directory. */
  readonly directory: string;
  /** The canonical absolute definition path. */
  readonly definition: string;
  /** The definition text, already decoded as UTF-8. */
  readonly text: string;
}

/** One bounded observation of the local reserved tree. */
export interface LocalHubSkillSet {
  /** The canonical team files directory, or undefined when it is not local. */
  readonly root: string | undefined;
  /** The canonical reserved skills directory, or undefined when it is absent or redirected. */
  readonly skillsRoot: string | undefined;
  /** The definitions that passed every containment rule, sorted by name. */
  readonly files: readonly LocalHubSkillFile[];
  /** A storage condition that made the whole tree unusable, reported instead of guessed. */
  readonly unavailable?: string;
}

export interface LocalHubSkillOptions {
  readonly signal?: AbortSignal | undefined;
}

/**
 * Observe the reserved tree of one local binding.
 * @param teamFilesRoot - the lexical absolute team files directory of the binding.
 * @param options - the caller lifetime.
 * @returns the canonical directories and the contained definitions.
 */
export async function readLocalHubSkills(
  teamFilesRoot: string,
  options: LocalHubSkillOptions = {},
): Promise<LocalHubSkillSet> {
  options.signal?.throwIfAborted();
  const root = await canonicalTeamRoot(teamFilesRoot);
  if (root === undefined) return { root: undefined, skillsRoot: undefined, files: [] };
  const skillsRoot = await containedSkillsRoot(root);
  if (skillsRoot === undefined) return { root, skillsRoot: undefined, files: [] };
  let names: string[];
  try {
    names = (await readdir(skillsRoot)).sort();
  } catch (error) {
    if (isAbsent(error)) return { root, skillsRoot: undefined, files: [] };
    throw error;
  }
  const files: LocalHubSkillFile[] = [];
  for (const name of names) {
    options.signal?.throwIfAborted();
    if (files.length >= HUB_SKILL_MAX_ENTRIES) break;
    if (!isHubSkillName(name)) continue;
    const file = await readContainedDefinition(skillsRoot, name, options.signal);
    if (file !== undefined) files.push(file);
  }
  return { root, skillsRoot, files };
}

/**
 * Read one definition from the current local bytes, applying the same
 * containment rules a fresh discovery applies.
 * @param teamFilesRoot - the lexical absolute team files directory of the binding.
 * @param name - the skill name, which must equal its directory name.
 * @param options - the caller lifetime.
 * @returns the contained definition, or undefined when it is absent or refused.
 */
export async function readLocalHubSkill(
  teamFilesRoot: string,
  name: string,
  options: LocalHubSkillOptions = {},
): Promise<LocalHubSkillFile | undefined> {
  options.signal?.throwIfAborted();
  if (!isHubSkillName(name)) return undefined;
  const root = await canonicalTeamRoot(teamFilesRoot);
  if (root === undefined) return undefined;
  const skillsRoot = await containedSkillsRoot(root);
  if (skillsRoot === undefined) return undefined;
  return await readContainedDefinition(skillsRoot, name, options.signal);
}

/** The canonical team files directory, or undefined when it is not present locally. */
async function canonicalTeamRoot(lexical: string): Promise<string | undefined> {
  const entry = await lstat(lexical).catch(() => null);
  if (entry === null || !entry.isDirectory()) return undefined;
  try {
    return await new TeamFileRoot(lexical).canonicalRoot();
  } catch (error) {
    if (error instanceof KanbanError) throw error;
    throw error;
  }
}

/**
 * The canonical reserved directory. It must be a real directory directly inside
 * the canonical team files directory: a redirected root refuses every skill
 * instead of following it.
 */
async function containedSkillsRoot(root: string): Promise<string | undefined> {
  const lexical = path.join(root, HUB_SKILLS_DIRECTORY);
  const entry = await lstat(lexical).catch(() => null);
  if (entry === null || !entry.isDirectory() || entry.isSymbolicLink()) return undefined;
  const canonical = await realpath(lexical).catch(() => undefined);
  return canonical !== undefined && canonical === lexical ? canonical : undefined;
}

/** One skill directory and definition that are real, contained, and bounded. */
async function readContainedDefinition(
  skillsRoot: string,
  name: string,
  signal: AbortSignal | undefined,
): Promise<LocalHubSkillFile | undefined> {
  const lexicalDirectory = path.join(skillsRoot, name);
  const directoryEntry = await lstat(lexicalDirectory).catch(() => null);
  if (directoryEntry === null || !directoryEntry.isDirectory() || directoryEntry.isSymbolicLink()) return undefined;
  const directory = await realpath(lexicalDirectory).catch(() => undefined);
  if (directory === undefined || directory !== lexicalDirectory) return undefined;
  const definition = path.join(directory, HUB_SKILL_DEFINITION);
  const definitionEntry = await lstat(definition).catch(() => null);
  if (definitionEntry === null || !definitionEntry.isFile() || definitionEntry.isSymbolicLink()) return undefined;
  if (definitionEntry.size > HUB_SKILL_MAX_DEFINITION_BYTES) return undefined;
  const canonicalDefinition = await realpath(definition).catch(() => undefined);
  if (canonicalDefinition !== definition) return undefined;
  signal?.throwIfAborted();
  const bytes = await readFile(canonicalDefinition).catch(() => undefined);
  if (bytes === undefined) return undefined;
  let text: string;
  try {
    text = decodeTeamFileText(bytes, 'skills/' + name + '/' + HUB_SKILL_DEFINITION);
  } catch {
    return undefined;
  }
  return { name, directory, definition: canonicalDefinition, text };
}

function isAbsent(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}
