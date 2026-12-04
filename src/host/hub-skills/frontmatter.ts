/**
 * The DSH-compatible skill frontmatter parser for Hub skills. It accepts the
 * same document shape the packaged filesystem provider accepts, so a team
 * writes one definition and either provider can serve it: a `---` fenced YAML
 * block with a required kebab-case `name` and `description`, optional
 * `whenToUse`, the canonical invocation switches, and optional `metadata`.
 *
 * A document that fails any rule is ineligible. Nothing here retries another
 * location, rewrites the document, or treats a failure as an instruction.
 *
 * @module
 */

import { parse as parseYaml } from 'yaml';
import { isHubSkillName } from './layout.js';

/** The invocation controls a definition declares. */
export interface HubSkillInvocation {
  readonly modelInvocable: boolean;
  readonly userInvocable: boolean;
}

/** One definition parsed from its authored text. */
export interface ParsedHubSkill {
  readonly name: string;
  readonly description: string;
  readonly whenToUse?: string;
  readonly invocation: HubSkillInvocation;
  readonly metadata?: Readonly<Record<string, unknown>>;
  /** The instruction body, with the frontmatter removed and surrounding blank lines trimmed. */
  readonly content: string;
}

/** Why a document is not an eligible definition. */
export type HubSkillDefect =
  | 'frontmatter-missing'
  | 'frontmatter-invalid'
  | 'name-missing'
  | 'name-invalid'
  | 'description-missing'
  | 'invocation-invalid'
  | 'metadata-invalid';

/** The parse outcome: one definition, or the first rule the document broke. */
export type HubSkillParse =
  | { readonly ok: true; readonly skill: ParsedHubSkill }
  | { readonly ok: false; readonly defect: HubSkillDefect };

const LEGACY_INVOCATION_KEYS: ReadonlyArray<readonly [string, string]> = [
  ['disableModelInvocation', 'disable-model-invocation'],
  ['modelInvocable', 'disable-model-invocation'],
  ['userInvocable', 'user-invocable'],
];

/**
 * Parse one authored skill document.
 * @param text - the complete UTF-8 text of a `SKILL.md`.
 * @returns the definition, or the defect that makes it ineligible.
 */
export function parseHubSkillDocument(text: string): HubSkillParse {
  const frontmatter = splitFrontmatter(text);
  if (frontmatter === undefined) return { ok: false, defect: 'frontmatter-missing' };
  let data: unknown;
  try {
    data = parseYaml(frontmatter.yaml);
  } catch {
    return { ok: false, defect: 'frontmatter-invalid' };
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return { ok: false, defect: 'frontmatter-invalid' };
  const fields = data as Record<string, unknown>;
  const name = nonEmptyString(fields['name']);
  if (name === undefined) return { ok: false, defect: 'name-missing' };
  if (!isHubSkillName(name)) return { ok: false, defect: 'name-invalid' };
  const description = nonEmptyString(fields['description']);
  if (description === undefined) return { ok: false, defect: 'description-missing' };
  let invocation: HubSkillInvocation;
  try {
    invocation = parseInvocation(fields);
  } catch {
    return { ok: false, defect: 'invocation-invalid' };
  }
  const whenToUse = nonEmptyString(fields['whenToUse']);
  const metadata = parseMetadata(fields['metadata']);
  if (metadata === null) return { ok: false, defect: 'metadata-invalid' };
  return {
    ok: true,
    skill: {
      name,
      description,
      ...(whenToUse === undefined ? {} : { whenToUse }),
      invocation,
      ...(metadata === undefined ? {} : { metadata }),
      content: frontmatter.body.trim(),
    },
  };
}

interface SplitFrontmatter {
  readonly yaml: string;
  readonly body: string;
}

/** Split the leading YAML block from the instruction body, tolerating CRLF files. */
function splitFrontmatter(raw: string): SplitFrontmatter | undefined {
  const firstBreak = raw.indexOf('\n');
  if (firstBreak < 0) return undefined;
  if (raw.slice(0, firstBreak).replace(/\r$/u, '') !== '---') return undefined;
  let lineStart = firstBreak + 1;
  while (lineStart <= raw.length) {
    const nextBreak = raw.indexOf('\n', lineStart);
    const lineEnd = nextBreak < 0 ? raw.length : nextBreak;
    if (raw.slice(lineStart, lineEnd).replace(/\r$/u, '') === '---') {
      return {
        yaml: raw.slice(firstBreak + 1, lineStart),
        body: raw.slice(nextBreak < 0 ? raw.length : nextBreak + 1),
      };
    }
    if (nextBreak < 0) return undefined;
    lineStart = nextBreak + 1;
  }
  return undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Read the canonical invocation switches. The camel-case spellings DSH removed
 * are rejected instead of ignored, so a team cannot believe a switch applies
 * when the pinned host would refuse the document.
 */
function parseInvocation(fields: Record<string, unknown>): HubSkillInvocation {
  for (const [legacy, canonical] of LEGACY_INVOCATION_KEYS) {
    if (Object.hasOwn(fields, legacy)) throw new Error('frontmatter field "' + legacy + '" is unsupported; use "' + canonical + '"');
  }
  const disableModelInvocation = frontmatterBoolean(fields, 'disable-model-invocation');
  const userInvocable = frontmatterBoolean(fields, 'user-invocable');
  return {
    modelInvocable: disableModelInvocation !== true,
    userInvocable: userInvocable !== false,
  };
}

function frontmatterBoolean(fields: Record<string, unknown>, key: string): boolean | undefined {
  if (!Object.hasOwn(fields, key)) return undefined;
  const value = fields[key];
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1') return true;
  if (value === 0 || value === '0') return false;
  if (typeof value === 'string') {
    switch (value.toLowerCase()) {
      case 'true':
      case 'yes':
      case 'on':
        return true;
      case 'false':
      case 'no':
      case 'off':
        return false;
    }
  }
  throw new TypeError('frontmatter field "' + key + '" must be a boolean');
}

/** A metadata map is passed through; a scalar or sequence is an invalid document. */
function parseMetadata(value: unknown): Record<string, unknown> | null | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
