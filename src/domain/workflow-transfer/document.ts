import type { Problem } from '../../shared/types.js';
import { KanbanError } from '../../shared/errors.js';

/**
 * One board as the import planner reads it.
 *
 * An archive's manifest carries this shape for every board, whatever level the board
 * was exported at. The planner classifies it against the destination Hub, so this
 * module holds only the entry type, the constructor, and the problem mapping; the
 * archive layout itself lives in `archive-format.ts`.
 */

/** One board entry as the planner reads it. */
export interface TransferBoard {
  readonly name: string;
  readonly workflowYaml: string;
  /** Null means the board records no choice and the destination decides. */
  readonly presetMode: 'operator' | 'host' | null;
  /** Null means the board allows every project; an empty list closes it to creation. */
  readonly projectKeys: readonly string[] | null;
  /** The stable identity of each authored stage, keyed by its authored identifier. */
  readonly stageIdentities: Readonly<Record<string, string>> | null;
}

/** One board as an exporter names it, before the entry normalizes it. */
export interface TransferBoardInput {
  readonly name: string;
  readonly workflowYaml: string;
  readonly presetMode?: 'operator' | 'host';
  readonly projectKeys?: readonly string[];
  readonly stageIdentities?: Readonly<Record<string, string>>;
}

/** One board entry built from the board it is exported from. */
export function transferBoard(input: TransferBoardInput): TransferBoard {
  const identities = input.stageIdentities === undefined
    ? []
    : Object.entries(input.stageIdentities).sort(([left], [right]) => left.localeCompare(right));
  return {
    name: input.name,
    workflowYaml: input.workflowYaml,
    presetMode: input.presetMode ?? null,
    projectKeys: input.projectKeys === undefined ? null : [...input.projectKeys],
    stageIdentities: identities.length === 0 ? null : Object.fromEntries(identities),
  };
}

/** One refusal as the interface reports it. */
export function transferProblem(error: unknown): Problem {
  if (error instanceof KanbanError) return { code: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }) };
  return { code: 'TRANSFER_FAILED', message: error instanceof Error ? error.message : String(error) };
}
