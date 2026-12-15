import { KanbanError } from '../../shared/errors.js';
import { TEAM_FILES_TRASH_DIRECTORY } from '../../shared/types.js';
import type { TeamFileEntry, TeamFileStore, TeamFileStoreSource } from '../sharing/team-file-store.js';
import {
  TEAM_FILE_MAX_INPUT_BYTES,
  TEAM_FILE_SEARCH_DEADLINE_MS,
  TEAM_FILE_SEARCH_MAX_MATCHES,
  TEAM_FILE_SEARCH_MAX_OUTPUT_BYTES,
  TEAM_FILE_SEARCH_MAX_PATHS,
} from './limits.js';
import { matchesTeamGlob, normalizeTeamGlob } from './pattern.js';
import { renderTeamFile, truncateTeamLine, type TeamFileRender } from './render.js';
import { normalizeTeamFilePath } from './root.js';
import { assertTextContent, assertTextPath, decodeTeamFileText, isBinaryPath } from './text.js';

const MAX_EDITS = 100;
const MAX_BATCH_FILES = 100;
const MAX_EXISTING_TEXT_LENGTH = 20_000;

export interface TeamFileSearchRequest { path?: string; content?: string; limit?: number }

export interface TeamFileSearchResult {
  provider: string;
  label: string;
  address: string;
  /** Matching paths. With a content pattern, only the files that produced a match. */
  paths: TeamFileEntry[];
  matches: Array<{ path: string; line: number; text: string }>;
  truncated: { paths?: true; matches?: true; bytes?: true; deadline?: true };
  head?: string;
}

export interface TeamFileReadRequest { path: string; offset?: number; limit?: number }

export interface TeamFileReadResult extends TeamFileRender {
  path: string;
  size: number;
  modifiedAt: string;
  head?: string;
}

export interface TeamFileCreateRequest { path: string; content: string }

export interface TeamFileEdit { old: string; new: string }

export interface TeamFileEditRequest { path: string; edits: TeamFileEdit[] }

export interface TeamFileDeleteRequest { path: string; confirmed?: boolean }

export interface TeamFileDeleteBatchRequest { paths: readonly string[]; confirmed?: boolean }

export interface TeamFileMove { from: string; to: string }

export interface TeamFileMoveRequest { moves: readonly TeamFileMove[] }

export interface TeamFileWriteResult { path: string; size: number; head?: string; replacements?: number }

export interface TeamFileDeleteResult { path: string; trashPath: string; head?: string }

export interface TeamFileDeleteBatchResult { deleted: Array<{ path: string; trashPath: string }>; head?: string }

export interface TeamFileMoveResult { moved: Array<{ from: string; to: string }>; head?: string }

/** Host reactions to a team file write, such as refreshing a derived catalog. */
export interface TeamFilesOptions {
  /** Called after a write that changed the Hub's team files; never on a read. */
  readonly onWrite?: (hubId: string) => void;
}

function notFound(relative: string): KanbanError {
  return new KanbanError('TEAM_FILE_NOT_FOUND', 'The team file "' + relative + '" does not exist.', { path: relative });
}

/** A file name that never collides with an earlier deletion of the same path. */
export function trashTimestamp(now: Date = new Date()): string {
  return now.toISOString().replace(/[:.]/g, '-');
}

/** The single occurrence of one existing text, or a refusal naming the replacement. */
function replaceExactlyOnce(content: string, edit: TeamFileEdit, index: number, relative: string): string {
  const first = content.indexOf(edit.old);
  const last = content.lastIndexOf(edit.old);
  if (first === -1 || first !== last) {
    const occurrences = first === -1 ? 0 : content.split(edit.old).length - 1;
    throw new KanbanError('TEAM_FILE_EDIT_CONFLICT', 'Replacement ' + (index + 1) + ' does not apply: the existing text occurs ' + occurrences + ' time(s) in "' + relative + '". Each existing text must occur exactly once.', { path: relative, index, occurrences });
  }
  // A literal splice, never String.replace, whose replacement string would
  // expand tokens such as $& and $$ instead of writing them.
  return content.slice(0, first) + edit.new + content.slice(first + edit.old.length);
}

function searchLimit(value: number | undefined): number {
  if (value === undefined) return TEAM_FILE_SEARCH_MAX_PATHS;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) throw new KanbanError('INVALID_INPUT', 'limit must be a positive whole number.');
  if (value > TEAM_FILE_SEARCH_MAX_PATHS) throw new KanbanError('INVALID_INPUT', 'limit must be at most ' + TEAM_FILE_SEARCH_MAX_PATHS + '.');
  return value;
}

function searchText(value: unknown): string {
  if (typeof value !== 'string') throw new KanbanError('INVALID_INPUT', 'A content pattern must be a string.');
  if (value.length === 0) throw new KanbanError('INVALID_INPUT', 'A content pattern is required; omit it to list paths only.');
  return value;
}

function normalizeEdits(value: unknown): TeamFileEdit[] {
  if (!Array.isArray(value) || value.length === 0) throw new KanbanError('INVALID_INPUT', 'At least one replacement is required.');
  if (value.length > MAX_EDITS) throw new KanbanError('INVALID_INPUT', 'A call can apply at most ' + MAX_EDITS + ' replacements.');
  return value.map((item, index) => {
    if (typeof item !== 'object' || item === null) throw new KanbanError('INVALID_INPUT', 'Replacement ' + (index + 1) + ' must be an object with an existing text and a new text.');
    const record = item as { old?: unknown; new?: unknown };
    if (typeof record.old !== 'string' || record.old.length === 0) throw new KanbanError('INVALID_INPUT', 'Replacement ' + (index + 1) + ' needs a non-empty existing text.');
    if (record.old.length > MAX_EXISTING_TEXT_LENGTH) throw new KanbanError('INVALID_INPUT', 'Replacement ' + (index + 1) + ' existing text is longer than ' + MAX_EXISTING_TEXT_LENGTH + ' characters.');
    if (typeof record.new !== 'string') throw new KanbanError('INVALID_INPUT', 'Replacement ' + (index + 1) + ' needs a new text; use an empty string to delete.');
    return { old: record.old, new: record.new };
  });
}

function normalizeMoves(value: unknown): Array<{ from: string; to: string }> {
  if (!Array.isArray(value) || value.length === 0) throw new KanbanError('INVALID_INPUT', 'At least one move is required.');
  if (value.length > MAX_BATCH_FILES) throw new KanbanError('INVALID_INPUT', 'A call can move at most ' + MAX_BATCH_FILES + ' files.');
  const moves = value.map((item, index) => {
    if (typeof item !== 'object' || item === null) throw new KanbanError('INVALID_INPUT', 'Move ' + (index + 1) + ' must be an object with a source and a destination.');
    const record = item as { from?: unknown; to?: unknown };
    if (typeof record.from !== 'string' || typeof record.to !== 'string') throw new KanbanError('INVALID_INPUT', 'Move ' + (index + 1) + ' needs a source and a destination path.');
    return { from: normalizeTeamFilePath(record.from), to: normalizeTeamFilePath(record.to) };
  });
  const sources = new Set<string>();
  const destinations = new Set<string>();
  for (const [index, move] of moves.entries()) {
    assertTextPath(move.to);
    if (sources.has(move.from)) throw new KanbanError('INVALID_INPUT', 'Move ' + (index + 1) + ' repeats source "' + move.from + '".', { path: move.from });
    if (destinations.has(move.to)) throw new KanbanError('INVALID_INPUT', 'Move ' + (index + 1) + ' repeats destination "' + move.to + '".', { path: move.to });
    if (move.from === move.to) throw new KanbanError('INVALID_INPUT', 'Move ' + (index + 1) + ' names the same source and destination.');
    sources.add(move.from);
    destinations.add(move.to);
  }
  const sourceIndex = new Map(moves.map((move, index) => [move.from, index] as const));
  for (const [index, move] of moves.entries()) {
    const later = sourceIndex.get(move.to);
    if (later !== undefined && later > index) throw new KanbanError('INVALID_INPUT', 'Move ' + (index + 1) + ' would overwrite the source "' + move.to + '" of a later move.', { path: move.to });
  }
  return moves;
}

function normalizeDeletePaths(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new KanbanError('INVALID_INPUT', 'At least one path is required.');
  if (value.length > MAX_BATCH_FILES) throw new KanbanError('INVALID_INPUT', 'A call can delete at most ' + MAX_BATCH_FILES + ' files.');
  const paths = value.map((item, index) => {
    if (typeof item !== 'string') throw new KanbanError('INVALID_INPUT', 'Path ' + (index + 1) + ' must be a string.');
    return normalizeTeamFilePath(item);
  });
  const seen = new Set<string>();
  for (const [index, relative] of paths.entries()) {
    if (seen.has(relative)) throw new KanbanError('INVALID_INPUT', 'Path ' + (index + 1) + ' repeats "' + relative + '".', { path: relative });
    seen.add(relative);
  }
  return paths;
}

/** Indentation and separators the tool's pretty-printed JSON adds around one item. */
const PRETTY_ITEM_OVERHEAD = 20;
/** How often a long file scan re-checks the deadline. */
const DEADLINE_LINE_STRIDE = 256;

function serializedBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value, null, 2), 'utf8') + PRETTY_ITEM_OVERHEAD;
}

async function headOf(store: TeamFileStore): Promise<string | undefined> {
  return store.head === undefined ? undefined : store.head();
}

async function withHead(store: TeamFileStore): Promise<{ head?: string }> {
  const head = await headOf(store);
  return head === undefined ? {} : { head };
}

/**
 * Team file semantics: the path gate, the text rules, search, the trash layout,
 * and the typed failures. It knows nothing about a transport, so the same rules
 * hold for a Git clone, a local folder, and a Drive folder. Every mutation runs
 * inside one lane acquisition that covers the whole read-modify-write, so two
 * callers can never both pass the same existence or uniqueness check.
 */
export class TeamFiles {
  constructor(
    private readonly source: TeamFileStoreSource,
    private readonly options: TeamFilesOptions = {},
  ) {}

  async search(hubId: string, request: TeamFileSearchRequest = {}): Promise<TeamFileSearchResult> {
    const resolved = this.source.store(hubId);
    const pattern = request.path === undefined ? undefined : normalizeTeamGlob(request.path);
    const content = request.content === undefined ? undefined : searchText(request.content);
    const limit = searchLimit(request.limit);
    const deadline = Date.now() + TEAM_FILE_SEARCH_DEADLINE_MS;
    const truncated: TeamFileSearchResult['truncated'] = {};
    // The listing itself cannot be interrupted; the deadline is checked the
    // moment it returns and again throughout the scan.
    const entries = await resolved.store.list();
    if (Date.now() > deadline) return { provider: resolved.provider, label: resolved.label, address: resolved.address, paths: [], matches: [], truncated: { deadline: true }, ...(await withHead(resolved.store)) };
    const candidates = entries.filter(entry => pattern === undefined || matchesTeamGlob(pattern, entry.path));
    const matches: TeamFileSearchResult['matches'] = [];
    const matchedEntries: TeamFileEntry[] = [];
    if (content === undefined) {
      const paths = candidates.slice(0, limit);
      if (candidates.length > paths.length) truncated.paths = true;
      return { provider: resolved.provider, label: resolved.label, address: resolved.address, paths, matches, truncated, ...(await withHead(resolved.store)) };
    }
    let outputBytes = 0;
    let stop = false;
    for (const entry of candidates) {
      if (matches.length >= TEAM_FILE_SEARCH_MAX_MATCHES) { truncated.matches = true; break; }
      if (Date.now() > deadline) { truncated.deadline = true; break; }
      if (isBinaryPath(entry.path)) continue;
      let file;
      try { file = await resolved.store.read(entry.path, { maxBytes: TEAM_FILE_MAX_INPUT_BYTES }); }
      catch (error) {
        // A file that cannot be text is skipped, not reported as a match.
        if (error instanceof KanbanError && (error.code === 'TEAM_FILE_TOO_LARGE' || error.code === 'TEAM_FILE_BINARY')) continue;
        throw error;
      }
      if (file === null) continue;
      let text: string;
      try { text = decodeTeamFileText(file.bytes, entry.path); }
      catch (error) {
        if (error instanceof KanbanError && error.code === 'TEAM_FILE_BINARY') continue;
        throw error;
      }
      let produced = false;
      const lines = text.split(/\r?\n/);
      for (let index = 0; index < lines.length; index++) {
        if (index % DEADLINE_LINE_STRIDE === 0 && Date.now() > deadline) { truncated.deadline = true; stop = true; break; }
        const line = lines[index] ?? '';
        if (!line.includes(content)) continue;
        const match = { path: entry.path, line: index + 1, text: truncateTeamLine(line) };
        if (outputBytes + serializedBytes(match) > TEAM_FILE_SEARCH_MAX_OUTPUT_BYTES) { truncated.bytes = true; stop = true; break; }
        outputBytes += serializedBytes(match);
        if (!produced) { produced = true; matchedEntries.push(entry); outputBytes += serializedBytes(entry); }
        matches.push(match);
        if (matches.length >= TEAM_FILE_SEARCH_MAX_MATCHES) { truncated.matches = true; stop = true; break; }
      }
      if (stop) break;
    }
    const paths = matchedEntries.slice(0, TEAM_FILE_SEARCH_MAX_PATHS);
    if (matchedEntries.length > paths.length) truncated.paths = true;
    return {
      provider: resolved.provider,
      label: resolved.label,
      address: resolved.address,
      paths,
      matches,
      truncated,
      ...(await withHead(resolved.store)),
    };
  }

  async read(hubId: string, request: TeamFileReadRequest): Promise<TeamFileReadResult> {
    const resolved = this.source.store(hubId);
    const relative = normalizeTeamFilePath(request.path);
    const file = await resolved.store.read(relative, { maxBytes: TEAM_FILE_MAX_INPUT_BYTES });
    if (file === null) throw notFound(relative);
    assertTextPath(relative);
    const text = decodeTeamFileText(file.bytes, relative);
    const rendered = renderTeamFile(text, { offset: request.offset, limit: request.limit });
    return { path: relative, ...rendered, size: file.size, modifiedAt: file.modifiedAt, ...(await withHead(resolved.store)) };
  }

  async create(hubId: string, request: TeamFileCreateRequest): Promise<TeamFileWriteResult> {
    const relative = normalizeTeamFilePath(request.path);
    assertTextPath(relative);
    if (typeof request.content !== 'string') throw new KanbanError('INVALID_INPUT', 'The team file content must be a string.');
    assertTextContent(request.content, relative);
    return this.source.exclusive(hubId, async () => {
      const resolved = this.source.store(hubId);
      await resolved.store.ensure();
      // The transport refuses a replacement itself, so a spelling the listing
      // never showed cannot be overwritten.
      const written = await resolved.store.create(relative, request.content);
      const head = written.head ?? (await headOf(resolved.store));
      this.options.onWrite?.(hubId);
      return { path: relative, size: written.size, ...(head === undefined ? {} : { head }) };
    });
  }

  async edit(hubId: string, request: TeamFileEditRequest): Promise<TeamFileWriteResult> {
    const relative = normalizeTeamFilePath(request.path);
    const edits = normalizeEdits(request.edits);
    return this.source.exclusive(hubId, async () => {
      const resolved = this.source.store(hubId);
      const existing = await resolved.store.read(relative, { maxBytes: TEAM_FILE_MAX_INPUT_BYTES });
      if (existing === null) throw notFound(relative);
      assertTextPath(relative);
      const text = decodeTeamFileText(existing.bytes, relative);
      let next = text;
      for (const [index, edit] of edits.entries()) next = replaceExactlyOnce(next, edit, index, relative);
      assertTextContent(next, relative);
      await resolved.store.ensure();
      const written = await resolved.store.write(relative, next, { operation: 'edit' });
      const head = written.head ?? (await headOf(resolved.store));
      this.options.onWrite?.(hubId);
      return { path: relative, size: written.size, replacements: edits.length, ...(head === undefined ? {} : { head }) };
    });
  }

  async remove(hubId: string, request: TeamFileDeleteRequest): Promise<TeamFileDeleteResult>;
  async remove(hubId: string, request: TeamFileDeleteBatchRequest): Promise<TeamFileDeleteBatchResult>;
  async remove(hubId: string, request: TeamFileDeleteRequest | TeamFileDeleteBatchRequest): Promise<TeamFileDeleteResult | TeamFileDeleteBatchResult> {
    const hasPath = typeof (request as TeamFileDeleteRequest).path === 'string';
    const hasPaths = (request as TeamFileDeleteBatchRequest).paths !== undefined;
    if (hasPath === hasPaths) throw new KanbanError('INVALID_INPUT', 'Deleting names either path or paths, never both and never neither.');
    if (hasPaths) return this.removeMany(hubId, request as TeamFileDeleteBatchRequest);
    const relative = normalizeTeamFilePath((request as TeamFileDeleteRequest).path);
    if (request.confirmed !== true) throw new KanbanError('CONFIRMATION_REQUIRED', 'Deleting the team file "' + relative + '" requires confirmed: true.', { path: relative });
    const trashPath = normalizeTeamFilePath(TEAM_FILES_TRASH_DIRECTORY + '/' + relative + '.' + trashTimestamp(), { allowTrash: true });
    return this.source.exclusive(hubId, async () => {
      const resolved = this.source.store(hubId);
      // The move is the existence check: a deletion never loads the file.
      const moved = await resolved.store.move(relative, trashPath, { operation: 'delete' });
      this.options.onWrite?.(hubId);
      return { path: relative, trashPath: moved.path, ...(await withHead(resolved.store)) };
    });
  }

  private async removeMany(hubId: string, request: TeamFileDeleteBatchRequest): Promise<TeamFileDeleteBatchResult> {
    const paths = normalizeDeletePaths(request.paths);
    if (request.confirmed !== true) throw new KanbanError('CONFIRMATION_REQUIRED', 'Deleting ' + paths.length + ' team files requires confirmed: true.');
    return this.source.exclusive(hubId, async () => {
      const resolved = this.source.store(hubId);
      const present = new Set((await resolved.store.list()).map(entry => entry.path));
      for (const relative of paths) if (!present.has(relative)) throw notFound(relative);
      const moved: Array<{ path: string; trashPath: string }> = [];
      try {
        for (const relative of paths) {
          const trashPath = normalizeTeamFilePath(TEAM_FILES_TRASH_DIRECTORY + '/' + relative + '.' + trashTimestamp(), { allowTrash: true });
          const result = await resolved.store.move(relative, trashPath, { operation: 'delete' });
          moved.push({ path: relative, trashPath: result.path });
        }
      } catch (error) {
        if (moved.length > 0) this.options.onWrite?.(hubId);
        const base = error instanceof KanbanError
          ? error
          : new KanbanError('TEAM_FILE_WRITE_FAILED', 'The team file batch deletion failed.', { cause: error instanceof Error ? error.message : String(error) });
        throw new KanbanError(base.code, base.message + ' ' + moved.length + ' file(s) were already moved to the trash and were not restored.', {
          ...base.details,
          moved,
          failed: paths[moved.length] ?? null,
        });
      }
      this.options.onWrite?.(hubId);
      return { deleted: moved, ...(await withHead(resolved.store)) };
    });
  }

  async move(hubId: string, request: TeamFileMoveRequest): Promise<TeamFileMoveResult> {
    const moves = normalizeMoves(request.moves);
    return this.source.exclusive(hubId, async () => {
      const resolved = this.source.store(hubId);
      const files = new Set((await resolved.store.list()).map(entry => entry.path));
      for (const move of moves) {
        if (!files.has(move.from)) throw notFound(move.from);
        if (files.has(move.to)) throw new KanbanError('TEAM_FILE_EXISTS', 'The team file "' + move.to + '" already exists. A move never replaces a file.', { path: move.to });
      }
      const applied: Array<{ from: string; to: string }> = [];
      try {
        for (const move of moves) {
          const result = await resolved.store.move(move.from, move.to, { operation: 'move' });
          applied.push({ from: move.from, to: result.path });
        }
      } catch (error) {
        const undone: Array<{ from: string; to: string }> = [];
        const notRestored: Array<{ from: string; to: string }> = [];
        for (const move of [...applied].reverse()) {
          try {
            await resolved.store.move(move.to, move.from, { operation: 'move' });
            undone.push(move);
          } catch {
            notRestored.push(move);
          }
        }
        if (applied.length > 0) this.options.onWrite?.(hubId);
        const base = error instanceof KanbanError
          ? error
          : new KanbanError('TEAM_FILE_WRITE_FAILED', 'The team file move failed.', { cause: error instanceof Error ? error.message : String(error) });
        throw new KanbanError(base.code, base.message + ' Undone: ' + undone.length + '; not restored: ' + notRestored.length + '.', {
          ...base.details,
          failed: moves[applied.length] ?? null,
          undone,
          notRestored,
        });
      }
      this.options.onWrite?.(hubId);
      return { moved: applied, ...(await withHead(resolved.store)) };
    });
  }
}
