import { describe, expect, it } from 'vitest';
import {
  ARCHIVE_FORMAT, ARCHIVE_VERSION, assertSafeEntryName, countManifest, isPreviousGzipExport, parseManifest, serializeManifest, taskAnswerFileEntry, taskAttachmentEntry, taskBundleEntry,
  taskEntry, taskQuestionsEntry, taskSessionEntry, type ArchiveManifest,
} from '../../src/domain/workflow-transfer/archive-format.js';

const YAML = 'name: Flow\ncolumns:\n  - id: a\n    label: A\n';
const manifest = (over: Partial<ArchiveManifest> = {}): ArchiveManifest => ({
  format: ARCHIVE_FORMAT, version: ARCHIVE_VERSION, origin: { hubName: 'Origin' }, categories: { conversations: true, attachments: true, code: true },
  boards: [{ boardId: 'b1', name: 'Board', level: 'tasks', workflowYaml: YAML, presetMode: null, projectKeys: null, stageIdentities: null }],
  projects: [{ key: 'app', name: 'App', defaultBranch: 'main', isGit: true }],
  tasks: [{ taskId: 't1', boardId: 'b1', projectKey: 'app', title: 'Task', branch: 'feature', conversationCount: 2, attachmentCount: 1 }],
  scheduleCount: 0, planCount: 0, advisories: [], omittedPlans: [], ...over,
});
const code = (action: () => unknown): string | undefined => { try { action(); return undefined; } catch (error) { return (error as { code?: string }).code; } };
const roundTrip = (value: unknown): ArchiveManifest => parseManifest(JSON.parse(JSON.stringify(value)));

describe('parseManifest', () => {
  it('reads a valid manifest back exactly', () => {
    const value = manifest();
    expect(roundTrip(value)).toEqual(value);
  });

  it('reports each refusal as its own condition', () => {
    expect(code(() => parseManifest(null))).toBe('TRANSFER_INVALID_DOCUMENT');
    expect(code(() => parseManifest([]))).toBe('TRANSFER_INVALID_DOCUMENT');
    expect(code(() => parseManifest({ ...manifest(), format: 'something-else' }))).toBe('TRANSFER_INVALID_DOCUMENT');
    expect(code(() => parseManifest({ ...manifest(), version: 'one' }))).toBe('TRANSFER_INVALID_DOCUMENT');
    expect(code(() => parseManifest({ ...manifest(), version: 0 }))).toBe('TRANSFER_INVALID_DOCUMENT');
    expect(code(() => parseManifest({ ...manifest(), boards: [] }))).toBe('TRANSFER_EMPTY');
  });

  it('refuses a newer version before its shape, naming the version and what is supported', () => {
    let failure: { code?: string; message?: string; details?: Record<string, unknown> } | undefined;
    try { parseManifest({ format: ARCHIVE_FORMAT, version: ARCHIVE_VERSION + 1, somethingNew: true }); } catch (error) { failure = error as typeof failure; }
    expect(failure?.code).toBe('TRANSFER_UNSUPPORTED_VERSION');
    expect(failure?.message).toContain('newer version');
    expect(failure?.details).toEqual({ version: ARCHIVE_VERSION + 1, supported: ARCHIVE_VERSION });
  });

  it('refuses a shape that does not match, including unknown fields', () => {
    expect(code(() => parseManifest({ ...manifest(), surprise: 1 }))).toBe('TRANSFER_INVALID_DOCUMENT');
    const board = { ...manifest().boards[0]!, level: 'everything' };
    expect(code(() => parseManifest({ ...manifest(), boards: [board] }))).toBe('TRANSFER_INVALID_DOCUMENT');
    expect(code(() => parseManifest({ ...manifest(), boards: [{ ...manifest().boards[0]!, boardId: '../evil' }] }))).toBe('TRANSFER_INVALID_DOCUMENT');
    expect(code(() => parseManifest({ ...manifest(), projects: [{ key: 'Not A Slug', name: 'App', defaultBranch: null, isGit: false }] }))).toBe('TRANSFER_INVALID_DOCUMENT');
  });

  it('refuses repeated board names, board identifiers, and task identifiers', () => {
    const board = manifest().boards[0]!;
    expect(code(() => parseManifest({ ...manifest(), boards: [board, { ...board, boardId: 'b2', name: ' BOARD ' }] }))).toBe('TRANSFER_INVALID_DOCUMENT');
    expect(code(() => parseManifest({ ...manifest(), boards: [board, { ...board, name: 'Other' }] }))).toBe('TRANSFER_INVALID_DOCUMENT');
    const task = manifest().tasks[0]!;
    expect(code(() => parseManifest({ ...manifest(), tasks: [task, { ...task, title: 'Again' }] }))).toBe('TRANSFER_INVALID_DOCUMENT');
  });

  it('refuses a task that belongs to a board exported without tasks or names a project the archive lacks', () => {
    const configOnly = { ...manifest().boards[0]!, level: 'config' as const };
    expect(code(() => parseManifest({ ...manifest(), boards: [configOnly] }))).toBe('TRANSFER_INVALID_DOCUMENT');
    expect(code(() => parseManifest({ ...manifest(), tasks: [{ ...manifest().tasks[0]!, boardId: 'missing' }] }))).toBe('TRANSFER_INVALID_DOCUMENT');
    expect(code(() => parseManifest({ ...manifest(), tasks: [{ ...manifest().tasks[0]!, projectKey: 'ghost' }] }))).toBe('TRANSFER_INVALID_DOCUMENT');
  });

  it('accepts a configuration-only archive with no tasks and no projects', () => {
    const value = manifest({ boards: [{ ...manifest().boards[0]!, level: 'config' }], tasks: [], projects: [] });
    expect(roundTrip(value)).toEqual(value);
  });
});

describe('serializeManifest', () => {
  it('writes the same bytes for the same manifest and sorts stage identities, so two exports can be compared', () => {
    const a = manifest({ boards: [{ ...manifest().boards[0]!, stageIdentities: { z: 'iz', a: 'ia' } }] });
    const b = manifest({ boards: [{ ...manifest().boards[0]!, stageIdentities: { a: 'ia', z: 'iz' } }] });
    expect(serializeManifest(a)).toBe(serializeManifest(b));
    expect(Object.keys(JSON.parse(serializeManifest(a)).boards[0].stageIdentities)).toEqual(['a', 'z']);
  });

  it('always states the format and the version this installation writes, and carries no clock or path', () => {
    const text = serializeManifest(manifest());
    const parsed = JSON.parse(text) as Record<string, unknown>;
    expect(parsed.format).toBe(ARCHIVE_FORMAT);
    expect(parsed.version).toBe(ARCHIVE_VERSION);
    expect(text).not.toMatch(/\/Users\/|\d{4}-\d{2}-\d{2}T/);
  });
});

describe('assertSafeEntryName', () => {
  it('keeps a safe name unchanged', () => {
    for (const name of ['manifest.json', 'tasks/t1/attachments/a-b_c.txt', 'hub/schedules.json', 'tasks/t1/sessions/s.jsonl', 'unicode/ação.txt']) expect(assertSafeEntryName(name)).toBe(name);
  });

  it('refuses every way a name can leave the archive', () => {
    for (const name of ['', '/etc/passwd', 'C:/x', 'c:evil', '../x', 'a/../b', 'a/./b', 'a//b', 'a\\b', 'a\u0000b', 'a\u001fb', 'x'.repeat(1025), '..']) {
      expect(code(() => assertSafeEntryName(name)), JSON.stringify(name)).toBe('TRANSFER_UNSAFE_ENTRY');
    }
  });

  it('allows a directory entry with one trailing slash and nothing else empty', () => {
    expect(assertSafeEntryName('tasks/')).toBe('tasks/');
    expect(code(() => assertSafeEntryName('tasks//'))).toBe('TRANSFER_UNSAFE_ENTRY');
  });

  it('does not echo a control character back into the message', () => {
    let message = '';
    try { assertSafeEntryName('bad\u0007name'); } catch (error) { message = (error as Error).message; }
    expect(message).not.toContain('\u0007');
  });
});

describe('entry names and counts', () => {
  it('builds names that are always safe for safe identifiers', () => {
    for (const name of [taskEntry('t1'), taskQuestionsEntry('t1', 's1'), taskBundleEntry('t1'), taskAttachmentEntry('t1', 'a1'), taskSessionEntry('t1', 's1'), taskAnswerFileEntry('t1', 's1', 'f1')]) expect(assertSafeEntryName(name)).toBe(name);
  });

  it('counts the tasks, conversations, and branches one board brings', () => {
    const two = manifest({ tasks: [
      { taskId: 't1', boardId: 'b1', projectKey: 'app', title: 'One', branch: 'x', conversationCount: 2, attachmentCount: 0 },
      { taskId: 't2', boardId: 'b1', projectKey: 'app', title: 'Two', branch: null, conversationCount: 3, attachmentCount: 0 },
    ] });
    expect(countManifest(two, 'b1')).toEqual({ tasks: 2, conversations: 5, branches: 1 });
    expect(countManifest(two, 'other')).toEqual({ tasks: 0, conversations: 0, branches: 0 });
  });

  it('recognizes the magic number of a previous gzip export', () => {
    expect(isPreviousGzipExport(Uint8Array.from([0x1f, 0x8b, 0x08]))).toBe(true);
    expect(isPreviousGzipExport(Uint8Array.from([0x50, 0x4b, 0x03, 0x04]))).toBe(false);
    expect(isPreviousGzipExport(Uint8Array.from([0x1f]))).toBe(false);
  });
});
