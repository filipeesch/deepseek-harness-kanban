import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session';
import { BoardAdministration, type BoardRevisionPort } from '../../src/host/board-administration.js';
import { HubRepository } from '../../src/host/hub-repository.js';
import { TaskAttachmentStore } from '../../src/host/task-attachments/store.js';
import { createRevisionLog, encodeRevisionLog } from '../../src/domain/revisions/log.js';
import { ARCHIVE_FORMAT, ARCHIVE_VERSION, COORDINATION_ENTRY, MANIFEST_ENTRY, PROJECTS_ENTRY, SCHEDULES_ENTRY, TRAILER_ENTRY, boardRevisionsEntry, taskAnswerFileEntry, taskAttachmentEntry, taskBundleEntry, taskEntry, taskQuestionsEntry, taskSessionEntry, type ArchiveManifest, type ManifestBoard, type ManifestTask } from '../../src/domain/workflow-transfer/archive-format.js';
import { ARCHIVE_MAX_MANIFEST_BYTES } from '../../src/domain/workflow-transfer/archive-format.js';
import { createTransferImporter, type TransferImportDeps } from '../../src/host/workflow-transfer/import-service.js';
import { exportBranch, type GitRunner } from '../../src/host/workflow-transfer/git-bundles.js';
import { TransferProgressRegistry } from '../../src/host/workflow-transfer/progress.js';
import { sessionLines, type SessionCopyPersistence } from '../../src/host/workflow-transfer/sessions.js';
import { ZipArchiveWriter } from '../../src/host/workflow-transfer/zip.js';
import type { HubSchedule, HubTask, Project } from '../../src/shared/types.js';
import { MemoryHubStorage } from './helpers.js';

const exec = promisify(execFile);
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const NOW = '2026-11-20T10:00:00.000Z';
const FLOW = 'name: Flow\ninitial_column: backlog\ncolumns:\n  - id: backlog\n    label: Backlog\n  - id: done\n    label: Done\n';

function runnerIn(dir: string): GitRunner {
  return async args => {
    try { const { stdout, stderr } = await exec('git', args, { cwd: dir, env }); return { exitCode: 0, stdout, stderr }; }
    catch (error) { const failure = error as { code?: number; stdout?: string; stderr?: string }; return { exitCode: typeof failure.code === 'number' ? failure.code : 1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' }; }
  };
}
async function commit(run: GitRunner, dir: string, file: string, text: string): Promise<string> {
  await writeFile(path.join(dir, file), text);
  await run(['add', '-A']);
  await run(['commit', '-q', '-m', 'add ' + file]);
  return (await run(['rev-parse', 'HEAD'])).stdout.trim();
}

const sessionHeader = (id: string): SessionHeader => ({ version: 4, id, createdAt: 1, cwd: '/old/place', isSeeded: false } as unknown as SessionHeader);
const sessionEvents = (count: number): SessionEvent[] => Array.from({ length: count }, (_, seq) => ({ seq, type: 'note', data: { text: 'event ' + String(seq) } }) as unknown as SessionEvent);

/** An in-memory session persistence: logs by id, with an optional id whose creation fails. */
function memorySessions(logs: Map<string, { header: SessionHeader; events: SessionEvent[] }>, failOn?: string): SessionCopyPersistence {
  return {
    async open(id) { const log = logs.get(id)!; return { header: log.header, inheritedEventCount: 0, async read(offset, length) { return { events: log.events.slice(offset, offset + length) }; }, async close() {} }; },
    async stat(id) { const log = logs.get(id); return log === undefined ? undefined : { eventCount: log.events.length }; },
    async exists(id) { return logs.has(id); },
    async create(header) {
      if (header.id === failOn) throw new Error('Injected session failure.');
      const log = { header, events: [] as SessionEvent[] };
      logs.set(header.id, log);
      return { async append(batch) { log.events.push(...batch); }, async flush() {}, async close() {} };
    },
  };
}

interface TaskSpec {
  id: string; boardId?: string; projectKey?: string; title?: string; sessions?: Array<{ id: string; parent?: string | null }>;
  attachments?: Array<{ id: string; name: string; data: Buffer }>; notes?: string[]; branch?: { name: string; tip: string; base: string | null; bundleFile: string | null };
  omitSessionLogs?: boolean;
  question?: { sessionId: string; answerFile: { id: string; name: string; data: Buffer } };
}
interface ArchiveSpec {
  boards?: Array<Partial<ManifestBoard> & { name: string }>;
  projects?: Array<{ key: string; name: string }>;
  tasks?: TaskSpec[];
  schedules?: Array<Partial<HubSchedule> & { id: string; projectKey: string }>;
  plan?: { id: string; owner: string; members: string[]; boardId?: string };
  revisionBoards?: string[];
  categories?: { conversations: boolean; attachments: boolean; code: boolean };
  trailer?: 'complete' | 'missing' | 'wrong-count';
  omitted?: ArchiveManifest['omittedPlans'];
}

function sourceTask(spec: TaskSpec, boardId: string): Record<string, unknown> {
  const sessionIds = (spec.sessions ?? []).map(session => session.id);
  return {
    id: spec.id, boardId, projectId: 'source-project', title: spec.title ?? 'Task ' + spec.id, description: 'Details of ' + spec.id, columnId: 'backlog', position: 1,
    sessionIds, closedSessionIds: [], effectiveCwd: '/source/place', worktree: { path: '/source/wt', branch: 'feature', owned: true, status: 'ready' }, operation: null,
    pendingTransition: { id: 'pt-' + spec.id, fromColumnId: 'backlog', columnId: 'done', mode: 'move', status: 'waiting' },
    recordedTransition: { fromColumnId: 'backlog', columnId: 'done', at: NOW, reason: 'because' },
    instructionPending: { columnId: 'backlog', enteredAt: 1 },
    autoMode: { enabled: true },
    attachments: (spec.attachments ?? []).map(file => ({ id: file.id, name: file.name, bytes: file.data.length, origin: 'upload' })),
    history: [{ kind: 'created', at: NOW, columnId: 'backlog' }],
    createdAt: NOW, updatedAt: NOW,
  };
}

async function writeArchive(file: string, spec: ArchiveSpec, sessionLogs: Map<string, { header: SessionHeader; events: SessionEvent[] }>): Promise<void> {
  const boards: ManifestBoard[] = (spec.boards ?? [{ name: 'Delivery' }]).map((board, index) => ({
    boardId: board.boardId ?? 'src-board-' + String(index + 1), name: board.name, level: board.level ?? 'tasks', workflowYaml: board.workflowYaml ?? FLOW,
    presetMode: null, projectKeys: null, stageIdentities: null,
  }));
  const projects = spec.projects ?? [{ key: 'app', name: 'App' }];
  const tasks: ManifestTask[] = (spec.tasks ?? []).map(task => ({
    taskId: task.id, boardId: task.boardId ?? boards[0]!.boardId, projectKey: task.projectKey ?? projects[0]!.key, title: task.title ?? 'Task ' + task.id,
    branch: task.branch === undefined ? null : task.branch.name, conversationCount: (task.sessions ?? []).length, attachmentCount: (task.attachments ?? []).length,
  }));
  const manifest: ArchiveManifest = {
    format: ARCHIVE_FORMAT, version: ARCHIVE_VERSION, origin: { hubName: 'Origin Hub' }, categories: spec.categories ?? { conversations: true, attachments: true, code: true },
    boards, projects: projects.map(project => ({ key: project.key, name: project.name, defaultBranch: 'main', isGit: true })), tasks,
    scheduleCount: (spec.schedules ?? []).length, planCount: spec.plan === undefined ? 0 : 1, advisories: [], omittedPlans: spec.omitted ?? [],
  };
  const writer = new ZipArchiveWriter();
  const done = pipeline(writer.readable, createWriteStream(file));
  await writer.addBuffer(MANIFEST_ENTRY, JSON.stringify(manifest));
  await writer.addBuffer(PROJECTS_ENTRY, JSON.stringify({ projects: projects.map(project => ({ key: project.key, projectId: 'source-project-' + project.key })) }));
  if ((spec.schedules ?? []).length > 0) {
    await writer.addBuffer(SCHEDULES_ENTRY, JSON.stringify({ schedules: spec.schedules!.map(schedule => {
      const { projectKey, ...rest } = schedule;
      return { title: 'Nightly', prompt: 'Run', cron: '0 3 * * *', timeZone: 'UTC', newConversation: true, archiveWhenIdle: false, enabled: true, createdAt: NOW, updatedAt: NOW, ...rest, projectId: 'source-project-' + projectKey };
    }) }));
  }
  for (const boardId of spec.revisionBoards ?? []) {
    const log = createRevisionLog({ hubId: 'origin-hub', boardId, text: FLOW, at: NOW });
    await writer.addBuffer(boardRevisionsEntry(boardId), JSON.stringify({ log: encodeRevisionLog(log) }));
  }
  for (const task of spec.tasks ?? []) {
    const boardId = task.boardId ?? boards[0]!.boardId;
    const record = sourceTask(task, boardId);
    record.projectId = 'source-project-' + (task.projectKey ?? projects[0]!.key);
    const notes = (task.notes ?? []).map((content, index) => ({ id: task.id + '-note-' + String(index), taskId: task.id, content, createdAt: NOW, updatedAt: NOW }));
    await writer.addBuffer(taskEntry(task.id), JSON.stringify({
      task: record, notes, sessions: (task.sessions ?? []).map(session => ({ sessionId: session.id, parentSessionId: session.parent ?? null })),
      branch: task.branch === undefined ? null : { name: task.branch.name, tip: task.branch.tip, base: task.branch.base, bundled: task.branch.bundleFile !== null },
    }));
    for (const session of task.omitSessionLogs ? [] : task.sessions ?? []) {
      const chunks: Uint8Array[] = [];
      for await (const chunk of sessionLines(memorySessions(sessionLogs), session.id)) chunks.push(chunk);
      await writer.addStream(taskSessionEntry(task.id, session.id), chunks);
    }
    for (const file of task.attachments ?? []) await writer.addBuffer(taskAttachmentEntry(task.id, file.id), file.data, { method: 'store' });
    if (task.question !== undefined) {
      const { sessionId, answerFile } = task.question;
      await writer.addBuffer(taskQuestionsEntry(task.id, sessionId), JSON.stringify({
        projection: { version: 1, sessionId, events: [{ kind: 'human', seq: 0 }] }, drafts: null, revisions: null,
        answerFiles: [{ id: answerFile.id, name: answerFile.name, bytes: answerFile.data.length }],
      }));
      await writer.addBuffer(taskAnswerFileEntry(task.id, sessionId, answerFile.id), answerFile.data, { method: 'store' });
    }
    if (task.branch?.bundleFile) await writer.addBuffer(taskBundleEntry(task.id), await readFile(task.branch.bundleFile), { method: 'store' });
  }
  if (spec.plan !== undefined) {
    const plan = spec.plan;
    await writer.addBuffer(COORDINATION_ENTRY, JSON.stringify({
      plans: [{ id: plan.id, ownerTaskId: plan.owner, boardId: plan.boardId ?? boards[0]!.boardId, projectId: 'source-project-app', state: 'draft', revision: 1, members: plan.members, gates: [], createdAt: NOW, updatedAt: NOW }],
      entries: [], releases: [],
    }));
  }
  if (spec.trailer !== 'missing') await writer.addBuffer(TRAILER_ENTRY, JSON.stringify({ entryCount: spec.trailer === 'wrong-count' ? writer.entryCount + 5 : writer.entryCount, complete: true }));
  await writer.finalize();
  await done;
}

class Revisions implements BoardRevisionPort {
  async record(): Promise<void> {}
}

interface Harness {
  root: string; hubs: HubRepository; hubId: string; projectId: string; deps: TransferImportDeps; importer: ReturnType<typeof createTransferImporter>;
  sessions: Map<string, { header: SessionHeader; events: SessionEvent[] }>; sourceSessions: Map<string, { header: SessionHeader; events: SessionEvent[] }>;
  attachments: TaskAttachmentStore; answerFiles: TaskAttachmentStore;
  projections: Map<string, unknown>; revisionSaves: Array<{ boardId: string; hubId: string }>; discarded: string[]; worktreeReady: Array<{ taskId: string; path: string; sessionIds: readonly string[] }>;
  progress: TransferProgressRegistry; registered: Array<{ hubId: string; name: string; path: string }>;
  options: { failSession?: string; /** Fail the append of this conversation after the first events landed, leaving a partial log. */ failAppend?: string; failWorktree?: boolean; git?: GitRunner };
  archive(spec: ArchiveSpec, name?: string): Promise<string>;
}

const roots: string[] = [];
const repositories: HubRepository[] = [];
afterEach(async () => {
  for (const repository of repositories.splice(0)) await repository.close();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function harness(): Promise<Harness> {
  const root = await mkdtemp(path.join(tmpdir(), 'import-service-'));
  roots.push(root);
  let count = 0;
  const hubs = await HubRepository.open(new MemoryHubStorage(), { id: () => 'gen-' + String(++count), now: () => NOW });
  repositories.push(hubs);
  const hubId = hubs.defaultHubId();
  const appDir = path.join(root, 'app');
  await mkdir(appDir, { recursive: true });
  const project = await hubs.hub(hubId).saveProject({ name: 'App', projectPath: appDir, projectKey: 'app' });
  const sessions = new Map<string, { header: SessionHeader; events: SessionEvent[] }>();
  const sourceSessions = new Map<string, { header: SessionHeader; events: SessionEvent[] }>();
  const attachments = new TaskAttachmentStore(path.join(root, 'attachments'));
  const answerFiles = new TaskAttachmentStore(path.join(root, 'answers'));
  const projections = new Map<string, unknown>();
  const revisionSaves: Array<{ boardId: string; hubId: string }> = [];
  const discarded: string[] = [];
  const worktreeReady: Array<{ taskId: string; path: string; sessionIds: readonly string[] }> = [];
  const registered: Array<{ hubId: string; name: string; path: string }> = [];
  const progress = new TransferProgressRegistry();
  const options: Harness['options'] = {};
  const boards = new BoardAdministration({ hubs, revisions: new Revisions() });
  const memory = (): Map<string, unknown> => new Map();
  const drafts = memory(); const revisionRecords = memory();
  const deps: TransferImportDeps = {
    hubs,
    uploads: { require: async id => path.join(root, id), discard: async id => { discarded.push(id); } },
    boards,
    projects: {
      async register(registerHubId, input) {
        registered.push({ hubId: registerHubId, name: input.name, path: input.projectPath });
        const { stat } = await import('node:fs/promises');
        if (!(await stat(input.projectPath).then(info => info.isDirectory(), () => false))) throw new Error('The folder does not exist.');
        return hubs.hub(registerHubId).saveProject(input) as Promise<Project>;
      },
    },
    sessions: {
      open: async id => memorySessions(sessions).open(id, 'read'),
      stat: async id => memorySessions(sessions).stat(id),
      exists: async id => sessions.has(id),
      create: async (header, create) => {
        const writer = await memorySessions(sessions, options.failSession).create(header, create);
        if (header.id !== options.failAppend) return writer;
        let appended = 0;
        return { ...writer, async append(batch) { await writer.append(batch.slice(0, 1)); appended += 1; if (appended >= 1) throw new Error('Injected append failure.'); } };
      },
    },
    attachments,
    questions: {
      projections: { save: async (id, record) => { projections.set(id, record); }, remove: async id => projections.delete(id) },
      drafts: { save: async (id, record) => { drafts.set(id, record); }, remove: async id => drafts.delete(id) },
      revisions: { save: async (id, record) => { revisionRecords.set(id, record); }, remove: async id => revisionRecords.delete(id) },
      answerFiles,
    },
    revisionsStore: { save: async log => { revisionSaves.push({ boardId: log.boardId, hubId: log.hubId }); } },
    git: {
      runnerFor: async () => options.git,
      createWorktree: async (taskId, input) => {
        if (options.failWorktree) throw new Error('The worktree base path is not writable.');
        const target = path.join(root, 'worktrees', taskId);
        await mkdir(path.dirname(target), { recursive: true });
        const made = await options.git!(['worktree', 'add', target, input.branch]);
        if (made.exitCode !== 0) throw new Error(made.stderr);
        return { path: target };
      },
    },
    onWorktreeReady: async (taskId, worktreePath, sessionIds) => { worktreeReady.push({ taskId, path: worktreePath, sessionIds }); },
    scratchDir: path.join(root, 'scratch'),
    progress,
    ids: () => 'scratch-' + String(++count),
  };
  const importer = createTransferImporter(deps);
  let archives = 0;
  return {
    root, hubs, hubId, projectId: project.id, deps, importer, sessions, sourceSessions, attachments, answerFiles, projections, revisionSaves, discarded, worktreeReady, progress, registered, options,
    async archive(spec, name = 'archive-' + String(++archives) + '.zip') {
      await writeArchive(path.join(root, name), spec, sourceSessions);
      return name;
    },
  };
}

const settle = (h: Harness, name: string) => ({ hubId: h.hubId, uploadId: name });
const taskById = (h: Harness, id: string): HubTask | undefined => h.hubs.requireHub(h.hubId).tasks.find(task => task.id === id);

describe('import read', () => {
  it('plans new, conflicting and blocked boards with counts and project candidates, writing nothing', async () => {
    const h = await harness();
    h.sourceSessions.set('s-main', { header: sessionHeader('s-main'), events: sessionEvents(3) });
    h.sourceSessions.set('s-sub', { header: sessionHeader('s-sub'), events: sessionEvents(2) });
    const name = await h.archive({
      boards: [{ name: 'Delivery' }, { name: 'Kanban', level: 'config' }, { name: 'Broken', level: 'config', workflowYaml: 'not: [a valid workflow' }],
      projects: [{ key: 'app', name: 'App' }, { key: 'other', name: 'Other' }],
      tasks: [{ id: 't1', sessions: [{ id: 's-main' }, { id: 's-sub', parent: 's-main' }], branch: { name: 'feature', tip: 'a'.repeat(40), base: null, bundleFile: null } }, { id: 't2', projectKey: 'other' }],
      schedules: [{ id: 'sch-1', projectKey: 'other' }], plan: { id: 'plan-1', owner: 't1', members: ['t1'] },
      omitted: [{ planId: 'p9', ownerTitle: 'Owner', missingBoardName: 'Elsewhere' }],
    });
    const before = structuredClone(h.hubs.requireHub(h.hubId));
    const plan = await h.importer.read(settle(h, name));
    expect(h.hubs.requireHub(h.hubId)).toEqual(before);
    expect(plan.origin).toBe('Origin Hub');
    expect(plan.uploadId).toBe(name);
    const byName = new Map(plan.entries.map(entry => [entry.name, entry]));
    expect(byName.get('Delivery')).toMatchObject({ destination: 'create', level: 'tasks', taskCount: 2, conversationCount: 2, branchCount: 1 });
    expect(byName.get('Kanban')).toMatchObject({ destination: 'blocked', blockReason: 'name-conflict', level: 'config', taskCount: 0 });
    expect(byName.get('Broken')).toMatchObject({ destination: 'blocked', blockReason: 'invalid-workflow' });
    expect(plan.projects).toEqual([
      { key: 'app', name: 'App', taskCount: 1, scheduleCount: 0, match: { projectId: h.projectId, name: 'App' } },
      { key: 'other', name: 'Other', taskCount: 1, scheduleCount: 1, match: null },
    ]);
    expect(plan.scheduleCount).toBe(1);
    expect(plan.planCount).toBe(1);
    expect(plan.omittedPlans).toHaveLength(1);
  });

  it('refuses a previous gzip export, a missing trailer, and a wrong entry count', async () => {
    const h = await harness();
    await writeFile(path.join(h.root, 'old.json.gz'), gzipSync(Buffer.from('{}')));
    await expect(h.importer.read(settle(h, 'old.json.gz'))).rejects.toMatchObject({ code: 'TRANSFER_PREVIOUS_FORMAT' });
    const missing = await h.archive({ trailer: 'missing' });
    await expect(h.importer.read(settle(h, missing))).rejects.toMatchObject({ code: 'TRANSFER_INCOMPLETE', message: 'the archive is incomplete: the export that wrote it did not finish' });
    const wrong = await h.archive({ trailer: 'wrong-count' });
    await expect(h.importer.read(settle(h, wrong))).rejects.toMatchObject({ code: 'TRANSFER_INCOMPLETE' });
    await expect(h.importer.apply({ ...settle(h, missing), decisions: [], projects: [] })).rejects.toMatchObject({ code: 'TRANSFER_INCOMPLETE' });
    expect(h.discarded).toEqual([]);
  });
});

describe('import apply', () => {
  it('imports a task with everything it owns, neutral and closed', async () => {
    const h = await harness();
    h.sourceSessions.set('s-main', { header: sessionHeader('s-main'), events: sessionEvents(1200) });
    h.sourceSessions.set('s-sub', { header: sessionHeader('s-sub'), events: sessionEvents(2) });
    const big = Buffer.alloc(300_000, 7);
    const answer = Buffer.from('answer bytes');
    const name = await h.archive({
      tasks: [{ id: 't1', sessions: [{ id: 's-main' }, { id: 's-sub', parent: 's-main' }], notes: ['first', 'second'], attachments: [{ id: 'att1', name: 'big.bin', data: big }], question: { sessionId: 's-main', answerFile: { id: 'ans1', name: 'a.txt', data: answer } } }],
      revisionBoards: ['src-board-1'],
    });
    const result = await h.importer.apply({ ...settle(h, name), decisions: [], projects: [], progressId: 'p1' });
    expect(result.outcomes).toEqual([expect.objectContaining({ name: 'Delivery', status: 'created' })]);
    expect(result.tasks).toEqual([{ taskId: 't1', title: 'Task t1', boardName: 'Delivery', status: 'imported', conversations: 2, branch: { status: 'none' }, worktree: false }]);
    const hub = h.hubs.requireHub(h.hubId);
    const board = hub.boards.find(candidate => candidate.name === 'Delivery')!;
    const task = taskById(h, 't1')!;
    expect(task).toMatchObject({ boardId: board.id, projectId: h.projectId, effectiveCwd: path.join(h.root, 'app'), worktree: null, sessionIds: ['s-main', 's-sub'], closedSessionIds: ['s-main', 's-sub'], columnId: 'backlog', position: 1, title: 'Task t1', description: 'Details of t1' });
    for (const field of ['autoMode', 'pendingTransition', 'recordedTransition', 'instructionPending'] as const) expect(task[field]).toBeUndefined();
    expect(task.history).toEqual([{ kind: 'created', at: NOW, columnId: 'backlog' }]);
    expect(hub.notes.filter(note => note.taskId === 't1').map(note => note.content)).toEqual(['first', 'second']);
    expect(h.sessions.get('s-main')!.events).toHaveLength(1200);
    expect(h.sessions.get('s-main')!.events).toEqual(h.sourceSessions.get('s-main')!.events);
    expect(h.sessions.get('s-main')!.header.cwd).toBe(path.join(h.root, 'app'));
    expect(h.sessions.get('s-sub')!.header.cwd).toBe(path.join(h.root, 'app'));
    expect(Buffer.from(await h.attachments.read('t1', { id: 'att1', name: 'big.bin', bytes: big.length }))).toEqual(big);
    expect(Buffer.from(await h.answerFiles.read('s-main', { id: 'ans1', name: 'a.txt', bytes: answer.length }))).toEqual(answer);
    expect(h.projections.get('s-main')).toMatchObject({ version: 1, sessionId: 's-main' });
    expect(h.revisionSaves).toEqual([{ boardId: board.id, hubId: h.hubId }]);
    expect(h.discarded).toEqual([name]);
    expect(h.progress.read('p1')).toMatchObject({ phase: 'finished', done: 1, total: 1 });
    expect(h.worktreeReady).toEqual([]);
  });

  it('drops attachment and conversation data the archive left out', async () => {
    const h = await harness();
    h.sourceSessions.set('s1', { header: sessionHeader('s1'), events: sessionEvents(1) });
    const name = await h.archive({ categories: { conversations: false, attachments: false, code: false }, tasks: [{ id: 't1', sessions: [{ id: 's1' }], attachments: [{ id: 'a', name: 'a.txt', data: Buffer.from('x') }] }] });
    // The archive builder wrote the entries anyway, so this proves the importer follows the manifest, not the entries.
    const result = await h.importer.apply({ ...settle(h, name), decisions: [], projects: [] });
    expect(result.tasks[0]).toMatchObject({ status: 'imported', conversations: 0 });
    const task = taskById(h, 't1')!;
    expect(task.attachments).toBeUndefined();
    expect(task.sessionIds).toEqual([]);
    expect(h.sessions.size).toBe(0);
    expect(await h.attachments.list('t1')).toEqual([]);
  });

  it('skips a task whose id exists and leaves existing data untouched', async () => {
    const h = await harness();
    const hub0 = h.hubs.requireHub(h.hubId);
    const boardId = hub0.boards[0]!.id;
    await h.hubs.hub(h.hubId).transact(draft => {
      draft.tasks.push({ id: 't1', boardId, projectId: h.projectId, title: 'Mine', description: 'keep', columnId: hub0.boards[0]!.workflow.initialColumnId, position: 1, sessionIds: [], closedSessionIds: [], effectiveCwd: path.join(h.root, 'app'), worktree: null, operation: null, createdAt: NOW, updatedAt: NOW });
      draft.notes.push({ id: 't1-note-0', taskId: 't1', content: 'mine', createdAt: NOW, updatedAt: NOW });
    });
    h.sourceSessions.set('s1', { header: sessionHeader('s1'), events: sessionEvents(2) });
    const name = await h.archive({ tasks: [{ id: 't1', sessions: [{ id: 's1' }], notes: ['theirs'], attachments: [{ id: 'a', name: 'a.txt', data: Buffer.from('x') }] }, { id: 't2' }] });
    const before = structuredClone(h.hubs.requireHub(h.hubId));
    const result = await h.importer.apply({ ...settle(h, name), decisions: [], projects: [] });
    expect(result.tasks.map(task => [task.taskId, task.status])).toEqual([['t1', 'skipped'], ['t2', 'imported']]);
    expect(result.tasks[0]!.reason).toMatch(/already exists/);
    const hub = h.hubs.requireHub(h.hubId);
    expect(hub.tasks.find(task => task.id === 't1')).toEqual(before.tasks.find(task => task.id === 't1'));
    expect(hub.notes.filter(note => note.taskId === 't1')).toEqual(before.notes);
    expect(h.sessions.size).toBe(0);
    expect(await h.attachments.list('t1')).toEqual([]);
    expect(hub.boards.find(board => board.id === boardId)).toEqual(before.boards.find(board => board.id === boardId));
  });

  it('skips a task another Hub of the installation already holds, and writes nothing for it', async () => {
    const h = await harness();
    // Task identifiers are unique across Hubs; this one lives elsewhere, so it must be skipped
    // before any attachment or conversation is written, not fail halfway through.
    h.deps.hubs.allTaskIds = () => new Set(['t1']);
    h.sourceSessions.set('s1', { header: sessionHeader('s1'), events: sessionEvents(2) });
    const name = await h.archive({ tasks: [{ id: 't1', sessions: [{ id: 's1' }], attachments: [{ id: 'a', name: 'a.txt', data: Buffer.from('x') }] }, { id: 't2' }] });
    const importer = createTransferImporter(h.deps);
    const result = await importer.apply({ ...settle(h, name), decisions: [], projects: [] });
    expect(result.tasks.map(task => [task.taskId, task.status])).toEqual([['t1', 'skipped'], ['t2', 'imported']]);
    expect(result.tasks[0]!.reason).toMatch(/another Hub/);
    expect(h.sessions.size).toBe(0);
    expect(await h.attachments.list('t1')).toEqual([]);
  });

  it('skips a task that appears in the Hub while its files are being written, removes those files, and leaves the newcomer untouched', async () => {
    const h = await harness();
    const hub0 = h.hubs.requireHub(h.hubId);
    const boardId = hub0.boards[0]!.id;
    // The classifier already ran when the attachment bytes are written, so this is the race the
    // second guard exists for: someone created the same task identifier in between.
    const store = h.deps.attachments;
    h.deps.attachments = {
      remove: (owner, attachment) => store.remove(owner, attachment),
      storeStream: async (owner, attachment, source) => {
        await store.storeStream(owner, attachment, source);
        await h.hubs.hub(h.hubId).transact(draft => {
          draft.tasks.push({ id: 't1', boardId, projectId: h.projectId, title: 'Created meanwhile', description: 'keep', columnId: hub0.boards[0]!.workflow.initialColumnId, position: 1, sessionIds: [], closedSessionIds: [], effectiveCwd: path.join(h.root, 'app'), worktree: null, operation: null, createdAt: NOW, updatedAt: NOW } as HubTask);
        });
      },
    };
    const name = await h.archive({ tasks: [{ id: 't1', attachments: [{ id: 'a', name: 'a.txt', data: Buffer.from('x') }] }] });
    const result = await createTransferImporter(h.deps).apply({ ...settle(h, name), decisions: [], projects: [] });
    expect(result.tasks).toEqual([expect.objectContaining({ taskId: 't1', status: 'skipped', reason: expect.stringMatching(/already exists/) })]);
    expect(taskById(h, 't1')).toMatchObject({ title: 'Created meanwhile', description: 'keep' });
    expect(await h.attachments.list('t1')).toEqual([]);
  });

  it('imports a restored task whose conversation survived the deletion, leaving that conversation exactly as it is', async () => {
    const h = await harness();
    // Deleting a task archives its conversations instead of removing them, so a restore meets the same identifiers.
    h.sessions.set('kept', { header: sessionHeader('kept'), events: sessionEvents(7) });
    h.sourceSessions.set('kept', { header: sessionHeader('kept'), events: sessionEvents(2) });
    h.sourceSessions.set('fresh', { header: sessionHeader('fresh'), events: sessionEvents(3) });
    const name = await h.archive({ tasks: [{ id: 't1', sessions: [{ id: 'kept' }, { id: 'fresh', parent: 'kept' }] }] });
    const before = structuredClone(h.sessions.get('kept'));
    const result = await h.importer.apply({ ...settle(h, name), decisions: [], projects: [] });
    expect(result.tasks).toEqual([expect.objectContaining({ taskId: 't1', status: 'imported', conversations: 1, reason: expect.stringMatching(/kept/) })]);
    expect(h.sessions.get('kept')).toEqual(before);
    expect(h.sessions.get('fresh')!.events).toHaveLength(3);
    const task = taskById(h, 't1')!;
    expect(task.sessionIds).toEqual(['fresh']);
    expect(task.closedSessionIds).toEqual(['fresh']);
  });

  it('names every conversation a failed task left behind, the partial one included, and leaves them alone on a retry', async () => {
    const h = await harness();
    h.sourceSessions.set('whole', { header: sessionHeader('whole'), events: sessionEvents(3) });
    h.sourceSessions.set('half', { header: sessionHeader('half'), events: sessionEvents(5) });
    h.options.failAppend = 'half';
    const name = await h.archive({ tasks: [{ id: 't1', sessions: [{ id: 'whole' }, { id: 'half', parent: 'whole' }] }] });
    const first = await createTransferImporter(h.deps).apply({ ...settle(h, name), decisions: [], projects: [] });
    expect(first.tasks[0]).toMatchObject({ status: 'failed', reason: expect.stringContaining('Injected append failure') });
    // Both logs are named, and the text says the last one may be incomplete: that is the whole disclosure.
    expect(first.tasks[0]!.reason).toContain('whole, half');
    expect(first.tasks[0]!.reason).toMatch(/may be incomplete/);
    expect(first.tasks[0]!.reason).toMatch(/importing again leaves them as they are/);
    expect(taskById(h, 't1')).toBeUndefined();
    expect(h.sessions.get('half')!.events).toHaveLength(1);

    // Retrying imports the task without those conversations and does not touch either log, and says so.
    h.options.failAppend = undefined;
    // The first attempt already created the board, so the retry settles that conflict as a copy; the task is what is under test.
    const created = h.hubs.requireHub(h.hubId).boards.find(board => board.name === 'Delivery')!;
    const retry = await createTransferImporter(h.deps).apply({ ...settle(h, name), decisions: [{ name: 'Delivery', settlement: 'copy', copyName: 'Delivery (retry)', targetBoardId: created.id }], projects: [] });
    expect(retry.tasks[0]).toMatchObject({ status: 'imported', conversations: 0, reason: expect.stringMatching(/whole, half/) });
    expect(h.sessions.get('half')!.events).toHaveLength(1);
    expect(h.sessions.get('whole')!.events).toHaveLength(3);
    expect(taskById(h, 't1')!.sessionIds).toEqual([]);
  });

  it('refuses a task record larger than a record may be, instead of parsing it on the main thread', async () => {
    const h = await harness();
    const huge = 'x'.repeat(ARCHIVE_MAX_MANIFEST_BYTES + 1024);
    const name = await h.archive({ tasks: [{ id: 't1', title: huge }] });
    const result = await h.importer.apply({ ...settle(h, name), decisions: [], projects: [] }).catch(error => error as { code?: string });
    // A manifest that big is refused at read; a task record that big fails its own task and nothing else.
    expect(JSON.stringify(result)).toMatch(/TRANSFER_TOO_LARGE|too large|exceeds/i);
    expect(taskById(h, 't1')).toBeUndefined();
  });

  it('refuses an archive whose declared contents cannot fit the free space, before writing anything', async () => {
    const h = await harness();
    const name = await h.archive({ tasks: [{ id: 't1', attachments: [{ id: 'a', name: 'a.txt', data: Buffer.alloc(4096, 1) }] }] });
    const before = structuredClone(h.hubs.requireHub(h.hubId));
    h.deps.uploads.freeBytes = async () => 1024;
    await expect(createTransferImporter(h.deps).apply({ ...settle(h, name), decisions: [], projects: [] })).rejects.toMatchObject({ code: 'TRANSFER_NO_SPACE' });
    expect(h.hubs.requireHub(h.hubId)).toEqual(before);
    expect(await h.attachments.list('t1')).toEqual([]);
    // The upload is kept, so the person can free space and press Import again.
    expect(h.discarded).toEqual([]);
    h.deps.uploads.freeBytes = async () => 10 * 1024 * 1024 * 1024;
    const result = await createTransferImporter(h.deps).apply({ ...settle(h, name), decisions: [], projects: [] });
    expect(result.tasks[0]).toMatchObject({ status: 'imported' });
  });

  it('does not refuse for space when the host cannot tell how much is free', async () => {
    const h = await harness();
    const name = await h.archive({ tasks: [{ id: 't1' }] });
    h.deps.uploads.freeBytes = async () => undefined;
    const result = await createTransferImporter(h.deps).apply({ ...settle(h, name), decisions: [], projects: [] });
    expect(result.tasks[0]).toMatchObject({ status: 'imported' });
  });

  it('skips the tasks and schedules of an ignored project', async () => {
    const h = await harness();
    const name = await h.archive({
      projects: [{ key: 'app', name: 'App' }, { key: 'other', name: 'Other' }],
      tasks: [{ id: 't1' }, { id: 't2', projectKey: 'other' }],
      schedules: [{ id: 'sch-app', projectKey: 'app' }, { id: 'sch-other', projectKey: 'other' }],
    });
    await expect(h.importer.apply({ ...settle(h, name), decisions: [], projects: [] })).rejects.toMatchObject({ code: 'TRANSFER_PROJECT_UNMAPPED' });
    expect(h.discarded).toEqual([]);
    const result = await h.importer.apply({ ...settle(h, name), decisions: [], projects: [{ key: 'other', action: 'ignore' }] });
    expect(result.tasks.map(task => [task.taskId, task.status])).toEqual([['t1', 'imported'], ['t2', 'skipped']]);
    expect(result.tasks[1]!.reason).toMatch(/ignored/);
    expect(result.schedules).toEqual([{ id: 'sch-app', title: 'Nightly', status: 'imported' }, { id: 'sch-other', title: 'Nightly', status: 'skipped', reason: expect.stringMatching(/ignored/) }]);
    expect(h.hubs.requireHub(h.hubId).schedules!.map(schedule => [schedule.id, schedule.enabled, schedule.projectId])).toEqual([['sch-app', false, h.projectId]]);
    expect(h.discarded).toEqual([name]);
  });

  it('adopts a project from a chosen folder and imports its tasks into it', async () => {
    const h = await harness();
    const folder = path.join(h.root, 'adopted');
    await mkdir(folder);
    const name = await h.archive({ projects: [{ key: 'app', name: 'App' }, { key: 'other', name: 'Other' }], tasks: [{ id: 't2', projectKey: 'other' }, { id: 't3', projectKey: 'other' }] });
    const result = await h.importer.apply({ ...settle(h, name), decisions: [], projects: [{ key: 'other', action: 'adopt', path: folder }] });
    expect(result.adoptedProjects).toEqual([{ key: 'other', projectId: expect.any(String), name: 'Other' }]);
    const adopted = h.hubs.requireHub(h.hubId).projects.find(project => project.id === result.adoptedProjects[0]!.projectId)!;
    expect(adopted).toMatchObject({ projectPath: folder, publishedKey: 'other' });
    expect(taskById(h, 't2')).toMatchObject({ projectId: adopted.id, effectiveCwd: folder });
    expect(result.tasks.every(task => task.status === 'imported')).toBe(true);
  });

  it('skips only the tasks of a project whose adoption fails', async () => {
    const h = await harness();
    const name = await h.archive({ projects: [{ key: 'app', name: 'App' }, { key: 'other', name: 'Other' }], tasks: [{ id: 't1' }, { id: 't2', projectKey: 'other' }], schedules: [{ id: 'sch-o', projectKey: 'other' }] });
    const result = await h.importer.apply({ ...settle(h, name), decisions: [], projects: [{ key: 'other', action: 'adopt', path: path.join(h.root, 'does-not-exist') }] });
    expect(result.adoptedProjects).toEqual([]);
    expect(result.tasks.map(task => [task.taskId, task.status])).toEqual([['t1', 'imported'], ['t2', 'skipped']]);
    expect(result.tasks[1]!.reason).toMatch(/could not be registered/);
    expect(result.schedules[0]).toMatchObject({ status: 'skipped' });
  });

  it('gives a copied board its tasks and keeps the replaced board history', async () => {
    const h = await harness();
    const name = await h.archive({ boards: [{ name: 'Kanban' }, { name: 'Other' }], tasks: [{ id: 't1' }, { id: 't2', boardId: 'src-board-2' }], revisionBoards: ['src-board-1', 'src-board-2'] });
    const existing = h.hubs.requireHub(h.hubId).boards[0]!;
    const plan = await h.importer.read(settle(h, name));
    const conflict = plan.entries.find(entry => entry.name === 'Kanban')!;
    expect(conflict.targetBoardId).toBe(existing.id);
    const result = await h.importer.apply({ ...settle(h, name), decisions: [{ name: 'Kanban', settlement: 'copy', targetBoardId: existing.id }], projects: [] });
    const copy = h.hubs.requireHub(h.hubId).boards.find(board => board.name === 'Kanban (imported)')!;
    expect(result.outcomes[0]).toMatchObject({ name: 'Kanban (imported)', status: 'created', boardId: copy.id });
    expect(taskById(h, 't1')).toMatchObject({ boardId: copy.id });
    expect(result.tasks.every(task => task.status === 'imported')).toBe(true);
    expect(h.hubs.requireHub(h.hubId).tasks.filter(task => task.boardId === existing.id)).toEqual([]);
    expect(h.revisionSaves.map(save => save.boardId).sort()).toEqual([copy.id, result.outcomes[1]!.boardId!].sort());

    // A replacement keeps the board's own history: nothing is saved for it.
    const h2 = await harness();
    const replace = await h2.archive({ boards: [{ name: 'Kanban' }], tasks: [{ id: 't1' }], revisionBoards: ['src-board-1'] });
    const target = h2.hubs.requireHub(h2.hubId).boards[0]!;
    const replaced = await h2.importer.apply({ ...settle(h2, replace), decisions: [{ name: 'Kanban', settlement: 'replace', targetBoardId: target.id }], projects: [] });
    expect(replaced.outcomes[0]).toMatchObject({ status: 'replaced', boardId: target.id });
    expect(h2.revisionSaves).toEqual([]);
    expect(taskById(h2, 't1')).toMatchObject({ boardId: target.id });
  });

  it('skips the tasks of a board that was skipped, blocked or stale', async () => {
    const h = await harness();
    const name = await h.archive({ boards: [{ name: 'Kanban' }, { name: 'Delivery' }], tasks: [{ id: 't1' }, { id: 't2', boardId: 'src-board-2' }] });
    const existing = h.hubs.requireHub(h.hubId).boards[0]!;
    const result = await h.importer.apply({ ...settle(h, name), decisions: [{ name: 'Kanban', settlement: 'skip', targetBoardId: existing.id }], projects: [] });
    expect(result.tasks.map(task => [task.taskId, task.status])).toEqual([['t1', 'skipped'], ['t2', 'imported']]);
    expect(result.tasks[0]!.reason).toMatch(/board of this task was not imported/);
    await expect(h.importer.apply({ ...settle(h, name), decisions: [{ name: 'Nope', settlement: 'skip' }], projects: [] })).rejects.toMatchObject({ code: 'TRANSFER_UNKNOWN_ENTRY' });
  });

  it('imports schedules disabled and plans only when every member exists', async () => {
    const h = await harness();
    const name = await h.archive({
      tasks: [{ id: 't1' }, { id: 't2' }], schedules: [{ id: 'sch-1', projectKey: 'app' }],
      plan: { id: 'plan-1', owner: 't1', members: ['t1', 't2'] },
    });
    const result = await h.importer.apply({ ...settle(h, name), decisions: [], projects: [] });
    expect(result.schedules).toEqual([{ id: 'sch-1', title: 'Nightly', status: 'imported' }]);
    expect(h.hubs.requireHub(h.hubId).schedules).toEqual([expect.objectContaining({ id: 'sch-1', enabled: false, projectId: h.projectId })]);
    expect(result.plans).toEqual([{ id: 'plan-1', title: 'Task t1', status: 'imported' }]);
    const plan = h.hubs.requireHub(h.hubId).coordination!.plans[0]!;
    expect(plan).toMatchObject({ id: 'plan-1', members: ['t1', 't2'], projectId: h.projectId, boardId: taskById(h, 't1')!.boardId });

    // The same plan with a member that was not imported is skipped.
    const h2 = await harness();
    const missing = await h2.archive({ tasks: [{ id: 't1' }, { id: 't2', projectKey: 'other' }], projects: [{ key: 'app', name: 'App' }, { key: 'other', name: 'Other' }], plan: { id: 'plan-1', owner: 't1', members: ['t1', 't2'] } });
    const skipped = await h2.importer.apply({ ...settle(h2, missing), decisions: [], projects: [{ key: 'other', action: 'ignore' }] });
    expect(skipped.plans).toEqual([{ id: 'plan-1', title: 'Task t1', status: 'skipped', reason: expect.stringMatching(/t2/) }]);
    expect(h2.hubs.requireHub(h2.hubId).coordination?.plans ?? []).toEqual([]);
  });

  it('isolates failures: a task whose conversations cannot be restored is removed again', async () => {
    const h = await harness();
    h.sourceSessions.set('good', { header: sessionHeader('good'), events: sessionEvents(2) });
    h.sourceSessions.set('bad', { header: sessionHeader('bad'), events: sessionEvents(2) });
    h.sourceSessions.set('bad-sub', { header: sessionHeader('bad-sub'), events: sessionEvents(2) });
    h.options.failSession = 'bad-sub';
    const name = await h.archive({ tasks: [
      { id: 't-bad', sessions: [{ id: 'bad' }, { id: 'bad-sub', parent: 'bad' }], notes: ['n'], attachments: [{ id: 'a', name: 'a.txt', data: Buffer.from('abc') }], question: { sessionId: 'bad', answerFile: { id: 'f', name: 'f.txt', data: Buffer.from('f') } } },
      { id: 't-good', sessions: [{ id: 'good' }], attachments: [{ id: 'a', name: 'a.txt', data: Buffer.from('abc') }] },
      { id: 't-missing', sessions: [{ id: 'never-exported' }], omitSessionLogs: true },
    ] });
    const result = await h.importer.apply({ ...settle(h, name), decisions: [], projects: [] }).catch(error => error as Error);
    if (result instanceof Error) throw result;
    expect(result.tasks.map(task => [task.taskId, task.status])).toEqual([['t-bad', 'failed'], ['t-good', 'imported'], ['t-missing', 'failed']]);
    expect(result.tasks[0]!.reason).toMatch(/Injected session failure/);
    expect(result.tasks[0]!.reason).toMatch(/stay stored/);
    expect(result.tasks[0]!.reason).toContain('bad');
    expect(result.tasks[2]!.reason).toMatch(/no log for conversation/);
    expect(taskById(h, 't-bad')).toBeUndefined();
    expect(h.hubs.requireHub(h.hubId).notes.filter(note => note.taskId === 't-bad')).toEqual([]);
    expect(await h.attachments.list('t-bad')).toEqual([]);
    expect(await h.answerFiles.list('bad')).toEqual([]);
    expect(h.projections.has('bad')).toBe(false);
    expect(taskById(h, 't-good')).toBeDefined();
    expect(await h.attachments.list('t-good')).toHaveLength(1);
    expect(h.discarded).toEqual([name]);
  });
});

describe('branch and worktree restoration', () => {
  let source: string; let dest: string; let sourceRun: GitRunner; let destRun: GitRunner; let baseTip: string; let tip: string; let bundle: string;

  async function gitHarness(setup?: (h: Harness) => Promise<void>): Promise<{ h: Harness; name: (extra?: Partial<TaskSpec>) => Promise<string> }> {
    const h = await harness();
    source = path.join(h.root, 'source'); dest = path.join(h.root, 'app');
    await rm(dest, { recursive: true, force: true });
    await exec('git', ['init', '-q', '-b', 'main', source], { env });
    sourceRun = runnerIn(source);
    baseTip = await commit(sourceRun, source, 'a.txt', 'one');
    await exec('git', ['clone', '-q', source, dest], { env });
    destRun = runnerIn(dest);
    await sourceRun(['checkout', '-q', '-b', 'feature']);
    await commit(sourceRun, source, 'b.txt', 'two');
    tip = await commit(sourceRun, source, 'c.txt', 'three');
    bundle = path.join(h.root, 'feature.bundle');
    const exported = await exportBranch({ run: sourceRun, branch: 'feature', defaultBranch: 'main', file: bundle });
    expect(exported.bundled).toBe(true);
    h.options.git = destRun;
    await h.hubs.hub(h.hubId).transact(draft => { const project = draft.projects[0]!; project.projectPath = dest; project.gitRootPath = dest; project.defaultBranch = 'main'; });
    await setup?.(h);
    return { h, name: extra => h.archive({ tasks: [{ id: 't1', sessions: [{ id: 's1' }], branch: { name: 'feature', tip, base: baseTip, bundleFile: bundle }, ...extra }] }) };
  }

  it('creates the branch from its bundle, binds a worktree, and repoints the conversations', async () => {
    const { h, name } = await gitHarness(async h => { h.sourceSessions.set('s1', { header: sessionHeader('s1'), events: sessionEvents(1) }); });
    const archive = await name();
    const result = await h.importer.apply({ ...settle(h, archive), decisions: [], projects: [] });
    expect(result.tasks[0]).toMatchObject({ status: 'imported', worktree: true, branch: { status: 'created', name: 'feature' } });
    expect((await destRun(['rev-parse', 'refs/heads/feature'])).stdout.trim()).toBe(tip);
    const wt = path.join(h.root, 'worktrees', 't1');
    expect(taskById(h, 't1')).toMatchObject({ worktree: { path: wt, branch: 'feature', owned: true, status: 'ready' }, effectiveCwd: wt });
    expect(h.worktreeReady).toEqual([{ taskId: 't1', path: wt, sessionIds: ['s1'] }]);
    expect(await readdir(path.join(h.root, 'scratch'))).toEqual([]);
  });

  it('reuses a branch that already sits at the exported commit', async () => {
    const { h, name } = await gitHarness(async h => {
      h.sourceSessions.set('s1', { header: sessionHeader('s1'), events: sessionEvents(1) });
      await destRun(['fetch', '-q', source, 'refs/heads/feature:refs/heads/feature']);
    });
    const result = await h.importer.apply({ ...settle(h, await name()), decisions: [], projects: [] });
    expect(result.tasks[0]).toMatchObject({ status: 'imported', worktree: true, branch: { status: 'reused', name: 'feature' } });
  });

  it('refuses a hostile branch record in the archive without touching any branch of the repository', async () => {
    const hostileRecords = [{ name: '-D', tip: 'precious' }, { name: '--force', tip: 'a'.repeat(40) }, { name: 'ok', tip: 'precious' }, { name: 'a..b', tip: 'a'.repeat(40) }, { name: 'ok', tip: 'a'.repeat(40), base: '-x' }];
    for (const hostile of hostileRecords) {
      // Each record gets its own Hub: a task that was refused leaves nothing, but a second attempt must not be mistaken for a repeat.
      const { h } = await gitHarness(async setup => { setup.sourceSessions.set('s1', { header: sessionHeader('s1'), events: sessionEvents(1) }); });
      await destRun(['branch', 'precious']);
      const refs = async (): Promise<string> => (await destRun(['for-each-ref', '--format=%(refname) %(objectname)'])).stdout;
      const before = await refs();
      const archive = await h.archive({ tasks: [{ id: 't1', sessions: [{ id: 's1' }], branch: { base: null, bundleFile: null, ...hostile } }] });
      const result = await h.importer.apply({ ...settle(h, archive), decisions: [], projects: [] });
      // The record is not valid, so the task is not written at all: nothing partial is left behind either.
      expect(result.tasks[0], JSON.stringify(hostile)).toMatchObject({ status: 'failed', code: 'TRANSFER_INVALID_DOCUMENT' });
      expect(taskById(h, 't1')).toBeUndefined();
      expect(await refs()).toBe(before);
    }
  });

  it('never shows a host path in the reason of a failed checkout or a failed Git restore', async () => {
    // A checkout that fails with an error naming the directory it worked in, as real filesystem and Git errors do.
    const checkout = await gitHarness(async setup => { setup.sourceSessions.set('s1', { header: sessionHeader('s1'), events: sessionEvents(1) }); });
    const secret = path.join(checkout.h.root, 'private-profile', 'worktrees', 'feature');
    checkout.h.deps.git.createWorktree = async () => { throw new Error("EACCES: permission denied, mkdir '" + secret + "'"); };
    const first = await createTransferImporter(checkout.h.deps).apply({ ...settle(checkout.h, await checkout.name()), decisions: [], projects: [] });
    expect(first.tasks[0]).toMatchObject({ status: 'imported', worktree: false, branch: { reason: expect.stringContaining('permission denied') } });
    expect(JSON.stringify(first)).not.toContain(checkout.h.root);
    expect(JSON.stringify(first)).toContain('<path>/feature');

    // A Git command that fails with a message naming the bundle file, the scratch directory in it.
    const restore = await gitHarness(async setup => { setup.sourceSessions.set('s1', { header: sessionHeader('s1'), events: sessionEvents(1) }); });
    const real = restore.h.options.git!;
    restore.h.deps.git.runnerFor = async () => async args => (args[0] === 'bundle' && args[1] === 'verify'
      ? { exitCode: 1, stdout: '', stderr: 'error: cannot read bundle ' + args[2] + ': No such file or directory\n' }
      : real(args));
    const second = await createTransferImporter(restore.h.deps).apply({ ...settle(restore.h, await restore.name()), decisions: [], projects: [] });
    expect(second.tasks[0]).toMatchObject({ status: 'imported', branch: { status: 'failed', reason: expect.stringContaining('cannot read bundle') } });
    expect(JSON.stringify(second)).not.toContain(restore.h.root);
    expect(JSON.stringify(second)).not.toMatch(/\/(?:private\/)?(?:tmp|var|Users)\//);
  });

  it('keeps a divergent branch and imports the task without a worktree', async () => {
    const { h, name } = await gitHarness(async h => {
      h.sourceSessions.set('s1', { header: sessionHeader('s1'), events: sessionEvents(1) });
      await destRun(['checkout', '-q', '-b', 'feature']);
      await commit(destRun, dest, 'other.txt', 'diverged');
      await destRun(['checkout', '-q', 'main']);
    });
    const before = (await destRun(['rev-parse', 'refs/heads/feature'])).stdout.trim();
    const result = await h.importer.apply({ ...settle(h, await name()), decisions: [], projects: [] });
    expect(result.tasks[0]).toMatchObject({ status: 'imported', worktree: false, branch: { status: 'kept', name: 'feature', reason: expect.stringMatching(/another commit/) } });
    expect((await destRun(['rev-parse', 'refs/heads/feature'])).stdout.trim()).toBe(before);
    expect(taskById(h, 't1')).toMatchObject({ worktree: null, effectiveCwd: dest });
  });

  it('reports a missing base commit and creates no branch', async () => {
    const { h, name } = await gitHarness(async h => {
      h.sourceSessions.set('s1', { header: sessionHeader('s1'), events: sessionEvents(1) });
      // The destination repository shares no history with the source.
      await rm(dest, { recursive: true, force: true });
      await exec('git', ['init', '-q', '-b', 'main', dest], { env });
      destRun = runnerIn(dest);
      h.options.git = destRun;
      await commit(destRun, dest, 'unrelated.txt', 'unrelated');
    });
    const result = await h.importer.apply({ ...settle(h, await name()), decisions: [], projects: [] });
    expect(result.tasks[0]).toMatchObject({ status: 'imported', worktree: false, branch: { status: 'failed', name: 'feature', reason: expect.stringMatching(/needs commits/) } });
    expect((await destRun(['rev-parse', '--verify', '--quiet', 'refs/heads/feature'])).exitCode).not.toBe(0);
    expect(taskById(h, 't1')).toBeDefined();
  });

  it('imports the task without a worktree when the checkout cannot be created', async () => {
    const { h, name } = await gitHarness(async h => { h.sourceSessions.set('s1', { header: sessionHeader('s1'), events: sessionEvents(1) }); h.options.failWorktree = true; });
    const result = await h.importer.apply({ ...settle(h, await name()), decisions: [], projects: [] });
    expect(result.tasks[0]).toMatchObject({ status: 'imported', worktree: false, branch: { status: 'created', name: 'feature', reason: expect.stringMatching(/checkout could not be created/) } });
    expect(taskById(h, 't1')).toMatchObject({ worktree: null });
    expect(h.sessions.has('s1')).toBe(true);
  });

  it('leaves the branch alone when the project is not a Git repository', async () => {
    const h = await harness();
    h.sourceSessions.set('s1', { header: sessionHeader('s1'), events: sessionEvents(1) });
    const name = await h.archive({ tasks: [{ id: 't1', sessions: [{ id: 's1' }], branch: { name: 'feature', tip: 'a'.repeat(40), base: null, bundleFile: null } }] });
    const result = await h.importer.apply({ ...settle(h, name), decisions: [], projects: [] });
    expect(result.tasks[0]).toMatchObject({ status: 'imported', worktree: false, branch: { status: 'failed' } });
  });
});
