/**
 * The reserved team-files layout a Hub uses to publish skills, and the limits
 * that keep discovery bounded. A skill lives in `skills/<name>/SKILL.md` inside
 * the Hub's team files directory, and any other UTF-8 file beside it is a
 * resource the skill may reference.
 *
 * @module
 */

/** The one directory inside a Hub's team files that holds skill definitions. */
export const HUB_SKILLS_DIRECTORY = 'skills';

/** The definition file every eligible skill directory must hold. */
export const HUB_SKILL_DEFINITION = 'SKILL.md';

/** The native provider name a Hub skill is advertised under. */
export const HUB_SKILL_PROVIDER = 'kanban-team-files';

/** The catalog source a Hub skill is advertised under. */
export const HUB_SKILL_SOURCE = 'hub-team-files';

/**
 * Hub skills rank below the packaged providers inside one layer. Only the
 * kebab-case definition name participates in native precedence; this rank keeps
 * an ordinary provider of the same layer ahead when a future composition
 * registers one.
 */
export const HUB_SKILL_RANK = 900;

/** How many skill directories one observation reads. */
export const HUB_SKILL_MAX_ENTRIES = 100;

/** The largest definition a skill load reads; a larger or non-text file is ineligible. */
export const HUB_SKILL_MAX_DEFINITION_BYTES = 256 * 1024;

/** The kebab-case skill-name grammar DSH accepts. */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Whether a value is a valid kebab-case skill name. */
export function isHubSkillName(value: string): boolean {
  return SKILL_NAME.test(value);
}

/**
 * The skill directory a name reserves, relative to the team files directory.
 * @param name - the validated skill name.
 * @returns the POSIX relative directory, such as `skills/review`.
 */
export function hubSkillDirectory(name: string): string {
  return HUB_SKILLS_DIRECTORY + '/' + name;
}

/**
 * The definition path a name reserves, relative to the team files directory.
 * @param name - the validated skill name.
 * @returns the POSIX relative path, such as `skills/review/SKILL.md`.
 */
export function hubSkillDefinitionPath(name: string): string {
  return hubSkillDirectory(name) + '/' + HUB_SKILL_DEFINITION;
}

/**
 * The skill name a listed team-file path reserves, when the path is exactly one
 * skill definition inside the reserved layout.
 * @param path - a POSIX path relative to the team files directory.
 * @returns the declared name, or undefined for every other path.
 */
export function hubSkillEntryName(path: string): string | undefined {
  const segments = path.split('/');
  if (segments.length !== 3) return undefined;
  const [directory, name, definition] = segments;
  if (directory !== HUB_SKILLS_DIRECTORY || definition !== HUB_SKILL_DEFINITION) return undefined;
  if (name === undefined || !isHubSkillName(name)) return undefined;
  return name;
}
