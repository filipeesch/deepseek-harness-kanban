import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session';
import { createBoard } from '../../src/domain/hub-schema.js';
import { parseManifest, taskAnswerFileEntry, taskAttachmentEntry, taskBundleEntry, taskEntry, taskQuestionsEntry, taskSessionEntry, trailerSchema } from '../../src/domain/workflow-transfer/archive-format.js';
import { KanbanError } from '../../src/shared/errors.js';
import { createTransferExporter, type TransferExportDeps } from '../../src/host/workflow-transfer/export-service.js';
import type { GitRunner } from '../../src/host/workflow-transfer/git-bundles.js';
import { TransferProgressRegistry } from '../../src/host/workflow-transfer/progress.js';
import type { SessionCopyPersistence } from '../../src/host/workflow-transfer/sessions.js';
import { ZipArchiveReader } from '../../src/host/workflow-transfer/zip.js';
import type { HubState, HubTask, TransferCategories } from '../../src/shared/types.js';

const exec = promisify(execFile);
const ALL: TransferCategories = { conversations: true, attachments: true, code: true };
const NOW = '2026-11-20T10:00:00.000Z';
const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };

const task = (id: string, boardId: string, extra: Partial<HubTask> = {}): HubTask => ({
  id, boardId, projectId: 'p1', title: 'Task ' + id, description: 'Body of ' + id, columnId: 'todo', position: 0,
  sessionIds: [], closedSessionIds: [], effectiveCwd: '/repo/api', worktree: null, operation: null, createdAt: NOW, updatedAt: NOW, ...extra,
});

function buildHub(): HubState {
  const boardA = createBoard('board-a', 'Alpha', NOW);
  const boardB = createBoard('board-b', 'Beta', NOW);
  const boardC = createBoard('board-c', 'Gamma', NOW);
  return {
    id: 'hub-1', name: 'Team Hub', revision: 5,
    projects: [{ id: 'p1', name: 'API', projectPath: '/repo/api', projectKey: 'api' }],
    boards: [boardA, boardB, boardC],
    tasks: [
      task('t1', 'board-a', {
        sessionIds: ['s-main'], closedSessionIds: ['s-old'],
        attachments: [{ id: 'att1', name: 'spec.txt', bytes: 5, origin: 'upload' }],
      }),
      task('t2', 'board-b'),
      task('t3', 'board-c'),
    ],
    notes: [
      { id: 'n1', taskId: 't1', content: 'first', createdAt: NOW, updatedAt: NOW },
      { id: 'n2', taskId: 't1', content: 'second', createdAt: NOW, updatedAt: NOW },
      { id: 'n3', taskId: 't2', content: 'other', createdAt: NOW, updatedAt: NOW },
    ],
    schedules: [{ id: 'sch1', title: 'Nightly', prompt: 'go', cron: '0 3 * * *', timeZone: 'UTC', projectId: 'p1', newConversation: true, archiveWhenIdle: false, enabled: true, createdAt: NOW, updatedAt: NOW }],
    coordination: {
      plans: [
        { id: 'plan-ok', ownerTaskId: 't1', boardId: 'board-a', projectId: 'p1', state: 'draft', revision: 1, members: ['t1', 't2'], gates: [] },
        { id: 'plan-cut', ownerTaskId: 't1', boardId: 'board-a', projectId: 'p1', state: 'draft', revision: 1, members: ['t1', 't3'], gates: [] },
      ],
      entries: [{ entryId: 'e1', taskId: 't2', columnId: 'todo', stageIdentity: 'todo' }],
      releases: [],
    },
    createdAt: NOW, updatedAt: NOW,
  } as unknown as HubState;
}

const header = (id: string): SessionHeader => ({ version: 4, id, createdAt: 1, cwd: '/old/place', isSeeded: false } as unknown as SessionHeader);
const events = (count: number): SessionEvent[] => Array.from({ length: count }, (_, seq) => ({ seq, type: 'note', data: { text: 'event ' + String(seq) } }) as unknown as SessionEvent);

interface Harness {
  deps: TransferExportDeps;
  hub: HubState;
  busy: Set<string>;
  dirty: Set<string>;
  progress: TransferProgressRegistry;
  advances: number[];
  scratch: string;
  onRead: { current: (() => void) | undefined };
}

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), 'export-service-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function harness(options: { git?: Partial<TransferExportDeps['git']>; hub?: HubState } = {}): Harness {
  const hub = options.hub ?? buildHub();
  const busy = new Set<string>();
  const dirty = new Set<string>();
  const logs = new Map<string, { header: SessionHeader; events: SessionEvent[] }>([
    ['s-main', { header: header('s-main'), events: events(1200) }],
    ['s-old', { header: header('s-old'), events: events(3) }],
    ['s-sub', { header: header('s-sub'), events: events(2) }],
  ]);
  const onRead: Harness['onRead'] = { current: undefined };
  const persistence: SessionCopyPersistence = {
    async open(id) {
      const log = logs.get(id)!;
      return { header: log.header, inheritedEventCount: 0, async read(offset, length) { onRead.current?.(); return { events: log.events.slice(offset, offset + length) }; }, async close() {} };
    },
    async stat(id) { const log = logs.get(id); return log === undefined ? undefined : { eventCount: log.events.length, sizeBytes: log.events.length * 10 }; },
    async exists(id) { return logs.has(id); },
    async create() { throw new Error('export never writes sessions'); },
  };
  const progress = new TransferProgressRegistry();
  const advances: number[] = [];
  const originalAdvance = progress.advance.bind(progress);
  progress.advance = (id, patch) => { if (patch.done !== undefined) advances.push(patch.done); originalAdvance(id, patch); };
  const deps: TransferExportDeps = {
    hubs: { requireHub: id => { if (id !== hub.id) throw new KanbanError('HUB_NOT_FOUND', 'Hub does not exist.'); return hub; } },
    sessions: { isIdle: async id => !busy.has(id) },
    persistence,
    lineageOf: async ids => ids.includes('s-main') ? [{ sessionId: 's-sub', parentSessionId: 's-main' }] : [],
    git: {
      runnerFor: async () => undefined,
      isDirty: async taskId => dirty.has(taskId),
      defaultBranch: () => 'main',
      ...options.git,
    },
    attachments: { openRead: async () => Readable.from([Buffer.from('he'), Buffer.from('llo')]) },
    questions: {
      projections: { load: id => (id === 's-main' ? { version: 1, events: [] } : undefined) },
      drafts: { load: () => undefined },
      revisions: { load: () => undefined },
      listAnswerFiles: async id => (id === 's-main' ? [{ id: 'f1', name: 'answer.txt', bytes: 3 }] : []),
      openAnswerFile: async () => Readable.from([Buffer.from('abc')]),
    },
    revisions: { load: async () => undefined },
    scratchDir: path.join(root, 'scratch'),
    progress,
    now: () => new Date('2026-11-20T12:00:00.000Z'),
  };
  return { deps, hub, busy, dirty, progress, advances, scratch: path.join(root, 'scratch'), onRead };
}

const query = (boards: Array<[string, 'config' | 'tasks']>, categories: TransferCategories = ALL, extra: { confirmDirty?: boolean } = {}) => ({
  hubId: 'hub-1', boards: boards.map(([boardId, level]) => ({ boardId, level })), categories, confirmDirty: extra.confirmDirty ?? false, progressId: 'export-1',
});

async function toFile(stream: Readable, name: string): Promise<string> {
  const file = path.join(root, name);
  await pipeline(stream, createWriteStream(file));
  return file;
}
async function failure(promise: Promise<unknown>): Promise<KanbanError> {
  try { await promise; } catch (error) { return error as KanbanError; }
  throw new Error('Expected a failure.');
}
async function entryText(reader: ZipArchiveReader, name: string): Promise<string> { return (await reader.readEntryBuffer(name, 64 * 1024 * 1024)).toString('utf8'); }

describe('export preparation', () => {
  it('lists every active task with its reasons, boards, and titles, and writes nothing', async () => {
    const h = harness();
    h.busy.add('s-main');
    h.hub.tasks.find(item => item.id === 't2')!.operation = { kind: 'create' } as never;
    const before = JSON.stringify(h.hub);
    const result = await createTransferExporter(h.deps).prepare({ hubId: 'hub-1', boards: [{ boardId: 'board-b', level: 'tasks' }, { boardId: 'board-a', level: 'tasks' }], categories: ALL });
    expect(result.active).toEqual([
      { taskId: 't1', title: 'Task t1', boardName: 'Alpha', reasons: ['turn'] },
      { taskId: 't2', title: 'Task t2', boardName: 'Beta', reasons: ['checkout-operation'] },
    ]);
    expect(JSON.stringify(h.hub)).toBe(before);
    expect(result.fileName).toBe('kanban-hub-team-hub-2026-11-20.zip');
    expect(result.boards.map(board => [board.name, board.level, board.taskCount])).toEqual([['Alpha', 'tasks', 1], ['Beta', 'tasks', 1]]);
  });

  it('estimates by category, honors category toggles, and reports omitted plans', async () => {
    const h = harness();
    const exporter = createTransferExporter(h.deps);
    const request = { hubId: 'hub-1', boards: [{ boardId: 'board-a', level: 'tasks' as const }, { boardId: 'board-b', level: 'tasks' as const }, { boardId: 'board-c', level: 'config' as const }], categories: ALL };
    const full = await exporter.prepare(request);
    expect(full.estimate.conversations).toBe((1200 + 3 + 2) * 10);
    expect(full.estimate.attachments).toBe(5);
    expect(full.estimate.code).toBe(0);
    expect(full.omittedPlans).toEqual([{ planId: 'plan-cut', ownerTitle: 'Task t1', missingBoardName: 'Gamma' }]);
    const lean = await exporter.prepare({ ...request, categories: { conversations: false, attachments: false, code: false } });
    expect(lean.estimate.conversations).toBe(0);
    expect(lean.estimate.attachments).toBe(0);
  });

  it('reports dirty checkouts only when code is exported, and external script advisories', async () => {
    const hub = buildHub();
    hub.tasks[0]!.worktree = { path: '/wt/t1', branch: 'feature', owned: true, status: 'ready' };
    const scripted = ['name: S', 'columns:', '  - id: todo', '    label: To do', '    scripted:', '      language: bash', '      file: ./run.sh', '      exits:', '        next: done', '  - id: done', '    label: Done', ''].join('\n');
    Object.assign(hub.boards[0]!, createBoard('board-a', 'Alpha', NOW, scripted));
    const h = harness({ hub });
    h.dirty.add('t1');
    const exporter = createTransferExporter(h.deps);
    const withCode = await exporter.prepare({ hubId: 'hub-1', boards: [{ boardId: 'board-a', level: 'tasks' }], categories: ALL });
    expect(withCode.dirty).toEqual([{ taskId: 't1', title: 'Task t1', boardName: 'Alpha' }]);
    expect(withCode.advisories).toEqual([{ boardName: 'Alpha', reason: 'external-script-source', detail: 'To do reads ./run.sh' }]);
    const without = await exporter.prepare({ hubId: 'hub-1', boards: [{ boardId: 'board-a', level: 'tasks' }], categories: { ...ALL, code: false } });
    expect(without.dirty).toEqual([]);
  });

  it('refuses an empty selection and an unknown board', async () => {
    const exporter = createTransferExporter(harness().deps);
    expect((await failure(exporter.prepare({ hubId: 'hub-1', boards: [], categories: ALL }))).code).toBe('TRANSFER_NOTHING_SELECTED');
    const unknown = await failure(exporter.prepare({ hubId: 'hub-1', boards: [{ boardId: 'nope', level: 'config' }], categories: ALL }));
    expect(unknown.code).toBe('BOARD_NOT_FOUND');
    expect((await failure(exporter.openExport(query([])))).code).toBe('TRANSFER_NOTHING_SELECTED');
    expect((await failure(exporter.openExport(query([['nope', 'config']])))).code).toBe('BOARD_NOT_FOUND');
  });
});

describe('export stream', () => {
  it('writes only the manifest for a configuration-only selection, identically twice', async () => {
    const h = harness();
    const exporter = createTransferExporter(h.deps);
    const run = async (name: string) => toFile((await exporter.openExport(query([['board-b', 'config'], ['board-a', 'config']]))).stream, name);
    const first = await run('one.zip');
    const second = await run('two.zip');
    expect((await readFile(first)).equals(await readFile(second))).toBe(true);
    const reader = await ZipArchiveReader.open(first);
    try {
      expect(reader.entries.map(entry => entry.name)).toEqual(['manifest.json', 'done.json']);
      const manifest = parseManifest(JSON.parse(await entryText(reader, 'manifest.json')));
      expect(manifest.boards.map(board => [board.name, board.level])).toEqual([['Alpha', 'config'], ['Beta', 'config']]);
      expect(manifest.tasks).toEqual([]);
      expect(await entryText(reader, 'manifest.json')).not.toContain('/repo');
      expect(trailerSchema.parse(JSON.parse(await entryText(reader, 'done.json')))).toEqual({ entryCount: 1, complete: true });
    } finally { await reader.close(); }
  });

  it('exports tasks with notes, attachments, conversations, question state, plans, and schedules', async () => {
    const h = harness();
    const exporter = createTransferExporter(h.deps);
    const file = await toFile((await exporter.openExport(query([['board-a', 'tasks'], ['board-b', 'tasks'], ['board-c', 'config']]))).stream, 'full.zip');
    const reader = await ZipArchiveReader.open(file);
    try {
      const names = reader.entries.map(entry => entry.name);
      expect(names).toEqual([
        'manifest.json', 'projects.json', 'hub/schedules.json', 'hub/coordination.json',
        taskEntry('t1'), taskAttachmentEntry('t1', 'att1'),
        taskSessionEntry('t1', 's-main'), taskQuestionsEntry('t1', 's-main'), taskAnswerFileEntry('t1', 's-main', 'f1'),
        taskSessionEntry('t1', 's-old'), taskSessionEntry('t1', 's-sub'),
        taskEntry('t2'), 'done.json',
      ]);
      const manifest = parseManifest(JSON.parse(await entryText(reader, 'manifest.json')));
      expect(manifest.tasks.map(item => [item.taskId, item.conversationCount, item.attachmentCount, item.branch])).toEqual([['t1', 3, 1, null], ['t2', 0, 0, null]]);
      expect(manifest.scheduleCount).toBe(1);
      expect(manifest.planCount).toBe(1);
      expect(manifest.omittedPlans).toEqual([{ planId: 'plan-cut', ownerTitle: 'Task t1', missingBoardName: 'Gamma' }]);
      expect(manifest.projects).toEqual([{ key: 'api', name: 'API', defaultBranch: null, isGit: false }]);
      const payload = JSON.parse(await entryText(reader, taskEntry('t1'))) as { task: HubTask; notes: Array<{ id: string }>; sessions: Array<{ sessionId: string; parentSessionId: string | null }> };
      expect(payload.task.id).toBe('t1');
      expect(payload.notes.map(note => note.id)).toEqual(['n1', 'n2']);
      expect(payload.sessions).toEqual([{ sessionId: 's-main', parentSessionId: null }, { sessionId: 's-old', parentSessionId: null }, { sessionId: 's-sub', parentSessionId: 's-main' }]);
      expect(await entryText(reader, taskAttachmentEntry('t1', 'att1'))).toBe('hello');
      expect(await entryText(reader, taskAnswerFileEntry('t1', 's-main', 'f1'))).toBe('abc');
      const lines = (await entryText(reader, taskSessionEntry('t1', 's-main'))).trim().split('\n');
      expect(lines).toHaveLength(1 + 1200 + 1);
      expect(JSON.parse(lines.at(-1)!)).toEqual({ kind: 'end', eventCount: 1200 });
      const coordination = JSON.parse(await entryText(reader, 'hub/coordination.json')) as { plans: Array<{ id: string }> };
      expect(coordination.plans.map(plan => plan.id)).toEqual(['plan-ok']);
      expect(trailerSchema.parse(JSON.parse(await entryText(reader, 'done.json'))).entryCount).toBe(names.length - 1);
    } finally { await reader.close(); }
    expect(h.progress.read('export-1')).toMatchObject({ phase: 'finished' });
  });

  it('keeps progress monotonic', async () => {
    const h = harness();
    await toFile((await createTransferExporter(h.deps).openExport(query([['board-a', 'tasks'], ['board-b', 'tasks']]))).stream, 'progress.zip');
    expect(h.advances.length).toBeGreaterThan(3);
    for (let index = 1; index < h.advances.length; index += 1) expect(h.advances[index]).toBeGreaterThanOrEqual(h.advances[index - 1]!);
    const last = h.progress.read('export-1')!;
    expect(last.phase).toBe('finished');
    expect(last.done).toBe(last.total);
  });

  it('leaves conversations, attachments, and bundles out when their categories are off', async () => {
    const hub = buildHub();
    hub.tasks[0]!.worktree = { path: '/wt/t1', branch: 'feature', owned: true, status: 'ready' };
    const h = harness({ hub, git: { runnerFor: async () => { throw new Error('code is off'); } } });
    h.dirty.add('t1');
    const stream = (await createTransferExporter(h.deps).openExport(query([['board-a', 'tasks']], { conversations: false, attachments: false, code: false }))).stream;
    const reader = await ZipArchiveReader.open(await toFile(stream, 'lean.zip'));
    try {
      const names = reader.entries.map(entry => entry.name);
      expect(names).toEqual(['manifest.json', 'projects.json', 'hub/schedules.json', taskEntry('t1'), 'done.json']);
      const manifest = parseManifest(JSON.parse(await entryText(reader, 'manifest.json')));
      expect(manifest.categories).toEqual({ conversations: false, attachments: false, code: false });
      expect(manifest.tasks[0]).toMatchObject({ conversationCount: 0, attachmentCount: 0, branch: null });
      const payload = JSON.parse(await entryText(reader, taskEntry('t1'))) as { sessions: unknown[]; task: { attachments?: unknown[] } };
      expect(payload.sessions).toEqual([]);
      expect(payload.task.attachments).toHaveLength(1);
    } finally { await reader.close(); }
  });

  it('refuses while tasks are active, naming each, before any stream exists', async () => {
    const h = harness();
    h.busy.add('s-main');
    h.hub.tasks.find(item => item.id === 't2')!.pendingTransition = { columnId: 'done' } as never;
    const error = await failure(createTransferExporter(h.deps).openExport(query([['board-a', 'tasks'], ['board-b', 'tasks']])));
    expect(error.code).toBe('TRANSFER_ACTIVE_TASKS');
    expect(error.message).toContain('"Task t1" (running a turn)');
    expect(error.message).toContain('"Task t2" (waiting on a pending transition)');
    expect((error.details!.tasks as unknown[]).length).toBe(2);
    expect(h.progress.read('export-1')).toMatchObject({ phase: 'failed' });
  });

  it('refuses while a task holds a message for a later stage, naming it, and exports once it is released', async () => {
    const h = harness();
    h.hub.tasks[0]!.heldMessages = [{ id: 'm1', fromSessionId: 's-main', columnId: 'done', body: 'for later', at: '2026-11-20T10:00:00.000Z' }];
    const exporter = createTransferExporter(h.deps);
    const prepared = await exporter.prepare({ hubId: 'hub-1', boards: [{ boardId: 'board-a', level: 'tasks' }], categories: ALL });
    expect(prepared.active).toEqual([expect.objectContaining({ taskId: 't1', reasons: ['held-message'] })]);
    const error = await failure(exporter.openExport(query([['board-a', 'tasks']])));
    expect(error.code).toBe('TRANSFER_ACTIVE_TASKS');
    expect(error.message).toContain('holding a message for a later stage');
    delete h.hub.tasks[0]!.heldMessages;
    await expect(exporter.openExport(query([['board-a', 'tasks']]))).resolves.toBeDefined();
  });

  it('refuses a dirty checkout until confirmed, then exports', async () => {
    const hub = buildHub();
    hub.tasks[1]!.worktree = { path: '/wt/t2', branch: 'feature', owned: true, status: 'ready' };
    const h = harness({ hub });
    h.dirty.add('t2');
    const exporter = createTransferExporter(h.deps);
    const refused = await failure(exporter.openExport(query([['board-b', 'tasks']])));
    expect(refused.code).toBe('TRANSFER_DIRTY_UNCONFIRMED');
    expect(refused.message).toContain('"Task t2"');
    const confirmed = await exporter.openExport(query([['board-b', 'tasks']], ALL, { confirmDirty: true }));
    const reader = await ZipArchiveReader.open(await toFile(confirmed.stream, 'dirty.zip'));
    try { expect(reader.has('done.json')).toBe(true); } finally { await reader.close(); }
  });

  it('aborts without a trailer when a task becomes active mid-export', async () => {
    const h = harness();
    let reads = 0;
    // s-sub is a subagent of s-main; the task is active only when a conversation it lists is busy.
    h.hub.tasks[0]!.sessionIds = ['s-main', 's-sub'];
    h.onRead.current = () => { reads += 1; if (reads === 2) h.busy.add('s-sub'); };
    const { stream } = await createTransferExporter(h.deps).openExport(query([['board-a', 'tasks']]));
    const file = path.join(root, 'aborted.zip');
    const error = await failure(pipeline(stream, createWriteStream(file)));
    expect(error.code).toBe('TRANSFER_TASK_CHANGED');
    expect(error.message).toContain('Task t1');
    expect((await failure(ZipArchiveReader.open(file))).code).toMatch(/^TRANSFER_/);
    expect(h.progress.read('export-1')).toMatchObject({ phase: 'failed' });
  });

  it('aborts when the task record changes between its checks', async () => {
    const h = harness();
    let reads = 0;
    h.onRead.current = () => { reads += 1; if (reads === 2) h.hub.tasks[0]!.title = 'Renamed'; };
    const { stream } = await createTransferExporter(h.deps).openExport(query([['board-a', 'tasks']]));
    const error = await failure(pipeline(stream, createWriteStream(path.join(root, 'changed.zip'))));
    expect(error.code).toBe('TRANSFER_TASK_CHANGED');
  });

  it('bundles a real branch through a scratch file and removes the scratch directory', async () => {
    const repo = path.join(root, 'repo');
    await exec('git', ['init', '-q', '-b', 'main', repo], { env: gitEnv });
    const run: GitRunner = async args => {
      try { const { stdout, stderr } = await exec('git', args, { cwd: repo, env: gitEnv }); return { exitCode: 0, stdout, stderr }; }
      catch (error) { const failed = error as { code?: number; stdout?: string; stderr?: string }; return { exitCode: typeof failed.code === 'number' ? failed.code : 1, stdout: failed.stdout ?? '', stderr: failed.stderr ?? '' }; }
    };
    await writeFile(path.join(repo, 'a.txt'), 'one'); await run(['add', '-A']); await run(['commit', '-q', '-m', 'base']);
    await run(['checkout', '-q', '-b', 'feature']);
    await writeFile(path.join(repo, 'b.txt'), 'two'); await run(['add', '-A']); await run(['commit', '-q', '-m', 'work']);
    const tip = (await run(['rev-parse', 'HEAD'])).stdout.trim();
    const hub = buildHub();
    hub.projects[0] = { ...hub.projects[0]!, gitRootPath: repo, defaultBranch: 'main' } as never;
    hub.tasks[1]!.worktree = { path: '/wt/t2', branch: 'feature', owned: true, status: 'ready' };
    const h = harness({ hub, git: { runnerFor: async () => run } });
    const exporter = createTransferExporter(h.deps);
    const prepared = await exporter.prepare({ hubId: 'hub-1', boards: [{ boardId: 'board-b', level: 'tasks' }], categories: ALL });
    expect(prepared.estimate.code).toBeGreaterThan(0);
    const { stream } = await exporter.openExport(query([['board-b', 'tasks']]));
    const file = await toFile(stream, 'code.zip');
    const reader = await ZipArchiveReader.open(file);
    try {
      const manifest = parseManifest(JSON.parse(await entryText(reader, 'manifest.json')));
      expect(manifest.tasks[0]!.branch).toBe('feature');
      expect(manifest.projects[0]).toMatchObject({ defaultBranch: 'main', isGit: true });
      const payload = JSON.parse(await entryText(reader, taskEntry('t2'))) as { branch: { name: string; tip: string; bundled: boolean } };
      expect(payload.branch).toMatchObject({ name: 'feature', tip, bundled: true });
      expect(reader.entries.map(entry => entry.name).filter(name => name.endsWith('.bundle'))).toEqual([taskBundleEntry('t2')]);
      const bundle = path.join(root, 'out.bundle');
      await pipeline(reader.openEntry(taskBundleEntry('t2')), createWriteStream(bundle));
      expect((await run(['bundle', 'verify', bundle])).exitCode).toBe(0);
    } finally { await reader.close(); }
    expect(await readdir(h.scratch)).toEqual([]);
  });

  it('stops a running Git bundle when the download is cancelled, and only then removes the scratch directory', async () => {
    const hub = buildHub();
    hub.projects[0] = { ...hub.projects[0]!, gitRootPath: '/repo', defaultBranch: 'main' } as never;
    hub.tasks[1]!.worktree = { path: '/wt/t2', branch: 'feature', owned: true, status: 'ready' };
    let stopped = false;
    let started!: () => void;
    const bundleStarted = new Promise<void>(resolve => { started = resolve; });
    const runner: GitRunner = async (args, options) => {
      if (args[0] === 'rev-parse') return { exitCode: 0, stdout: 'a'.repeat(40) + '\n', stderr: '' };
      if (args[0] === 'merge-base') return { exitCode: 0, stdout: 'b'.repeat(40) + '\n', stderr: '' };
      if (args[0] === 'rev-list') return { exitCode: 0, stdout: '10\n', stderr: '' };
      if (args[0] === 'bundle') {
        started();
        // A long bundle that ends only when told to: a pipeline that never passes a signal waits the full 20 s.
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 20_000);
          options?.signal?.addEventListener('abort', () => { stopped = true; clearTimeout(timer); reject(new Error('stopped')); }, { once: true });
        });
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    };
    const h = harness({ hub, git: { runnerFor: async () => runner } });
    const { stream } = await createTransferExporter(h.deps).openExport(query([['board-b', 'tasks']]));
    stream.on('error', () => undefined);
    stream.resume();
    await bundleStarted;
    stream.destroy(new Error('the browser went away'));
    await vi.waitFor(() => expect(stopped).toBe(true), { timeout: 5000 });
    await vi.waitFor(async () => expect(await readdir(h.scratch).catch(() => [])).toEqual([]), { timeout: 5000 });
  });
});
