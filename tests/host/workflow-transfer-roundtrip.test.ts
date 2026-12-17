import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session';
import { BoardAdministration, type BoardRevisionPort } from '../../src/host/board-administration.js';
import { HubRepository } from '../../src/host/hub-repository.js';
import { TaskAttachmentStore } from '../../src/host/task-attachments/store.js';
import { createTransferExporter } from '../../src/host/workflow-transfer/export-service.js';
import { createTransferImporter } from '../../src/host/workflow-transfer/import-service.js';
import type { GitRunner } from '../../src/host/workflow-transfer/git-bundles.js';
import { TransferProgressRegistry } from '../../src/host/workflow-transfer/progress.js';
import type { SessionCopyPersistence } from '../../src/host/workflow-transfer/sessions.js';
import type { HubTask, TransferCategories } from '../../src/shared/types.js';
import { MemoryHubStorage } from './helpers.js';

/**
 * The real exporter writing an archive file and the real importer reading it back.
 *
 * Each service has its own tests against hand-built archives; this is the only place
 * where what one writes is what the other reads, including the trailer, the manifest,
 * the entry names, the session JSON Lines, the attachment bytes, and a Git bundle.
 */

const exec = promisify(execFile);
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const NOW = '2026-11-20T10:00:00.000Z';
const ALL: TransferCategories = { conversations: true, attachments: true, code: true };
const FLOW = 'name: Flow\ninitial_column: backlog\ncolumns:\n  - id: backlog\n    label: Backlog\n  - id: done\n    label: Done\n';

const runnerIn = (dir: string): GitRunner => async args => {
  try { const { stdout, stderr } = await exec('git', args, { cwd: dir, env }); return { exitCode: 0, stdout, stderr }; }
  catch (error) { const failure = error as { code?: number; stdout?: string; stderr?: string }; return { exitCode: typeof failure.code === 'number' ? failure.code : 1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' }; }
};
const header = (id: string): SessionHeader => ({ version: 4, id, createdAt: 1, cwd: '/source/place', isSeeded: false } as unknown as SessionHeader);
const events = (count: number): SessionEvent[] => Array.from({ length: count }, (_, seq) => ({ seq, type: 'note', data: { text: 'event ' + String(seq) } }) as unknown as SessionEvent);
class Revisions implements BoardRevisionPort { async record(): Promise<void> {} }

type Logs = Map<string, { header: SessionHeader; events: SessionEvent[] }>;
function persistence(logs: Logs): SessionCopyPersistence {
  return {
    async open(id) { const log = logs.get(id)!; return { header: log.header, inheritedEventCount: 0, async read(offset, length) { return { events: log.events.slice(offset, offset + length) }; }, async close() {} }; },
    async stat(id) { const log = logs.get(id); return log === undefined ? undefined : { eventCount: log.events.length, sizeBytes: log.events.length * 10 }; },
    async exists(id) { return logs.has(id); },
    async create(created) { const log = { header: created, events: [] as SessionEvent[] }; logs.set(created.id, log); return { async append(batch) { log.events.push(...batch); }, async flush() {}, async close() {} }; },
  };
}

let root: string;
let count = 0;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), 'transfer-roundtrip-')); count = 0; });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('export then import', () => {
  it('moves a board, a task, its note, attachment, conversations and branch into a Hub that already holds the project', async () => {
    // ---- the source installation: a Hub, a real repository with a task branch, sessions, an attachment
    const sourceRepo = path.join(root, 'source-repo');
    await exec('git', ['init', '-q', '-b', 'main', sourceRepo], { env });
    const sourceGit = runnerIn(sourceRepo);
    await writeFile(path.join(sourceRepo, 'a.txt'), 'one');
    await sourceGit(['add', '-A']); await sourceGit(['commit', '-q', '-m', 'base']);
    await sourceGit(['checkout', '-q', '-b', 'feature']);
    await writeFile(path.join(sourceRepo, 'b.txt'), 'two');
    await sourceGit(['add', '-A']); await sourceGit(['commit', '-q', '-m', 'work']);
    const tip = (await sourceGit(['rev-parse', 'HEAD'])).stdout.trim();
    await sourceGit(['checkout', '-q', 'main']);

    const source = await HubRepository.open(new MemoryHubStorage(), { id: () => 'src-' + String(++count), now: () => NOW });
    const sourceHubId = source.defaultHubId();
    const sourceProject = await source.hub(sourceHubId).saveProject({ name: 'App', projectPath: sourceRepo, gitRootPath: sourceRepo, defaultBranch: 'main', projectKey: 'app' });
    const sourceAdmin = new BoardAdministration({ hubs: source, revisions: new Revisions() });
    const outcome = await sourceAdmin.importBoards({ hubId: sourceHubId, entries: [{ name: 'Delivery', destination: 'create', targetBoardId: null, copyName: null, workflowYaml: FLOW, presetMode: null, projectScope: undefined, stageIdentities: null }] });
    const boardId = (outcome.outcomes[0] as { boardId: string }).boardId;
    const taskRecord: HubTask = {
      id: 'task-1', boardId, projectId: sourceProject.id, title: 'Ship it', description: 'Details', columnId: 'backlog', position: 1,
      sessionIds: ['s-main'], closedSessionIds: [], effectiveCwd: sourceRepo, worktree: { path: sourceRepo, branch: 'feature', owned: true, status: 'ready' }, operation: null,
      autoMode: { enabled: true } as never, attachments: [{ id: 'att-1', name: 'spec.bin', bytes: 6, origin: 'upload' }], createdAt: NOW, updatedAt: NOW,
    };
    await source.hub(sourceHubId).transact(draft => {
      draft.tasks.push(taskRecord);
      draft.notes.push({ id: 'note-1', taskId: 'task-1', content: 'remember', createdAt: NOW, updatedAt: NOW });
    });
    const sourceLogs: Logs = new Map([['s-main', { header: header('s-main'), events: events(700) }], ['s-sub', { header: header('s-sub'), events: events(4) }]]);
    const exporter = createTransferExporter({
      hubs: source, sessions: { isIdle: async () => true }, persistence: persistence(sourceLogs),
      lineageOf: async ids => ids.includes('s-main') ? [{ sessionId: 's-sub', parentSessionId: 's-main' }] : [],
      git: { runnerFor: async () => sourceGit, isDirty: async () => false, defaultBranch: () => 'main' },
      attachments: { openRead: async () => Readable.from([Buffer.from('abc'), Buffer.from('def')]) },
      questions: { projections: { load: () => undefined }, drafts: { load: () => undefined }, revisions: { load: () => undefined }, listAnswerFiles: async () => [], openAnswerFile: async () => Readable.from([]) },
      revisions: { load: async () => undefined },
      scratchDir: path.join(root, 'export-scratch'), progress: new TransferProgressRegistry(), now: () => new Date('2026-11-20T12:00:00.000Z'),
    });
    const opened = await exporter.openExport({ hubId: sourceHubId, boards: [{ boardId, level: 'tasks' }], categories: ALL, confirmDirty: false, progressId: 'export-1' });
    const archive = path.join(root, 'export.zip');
    await pipeline(opened.stream, createWriteStream(archive));

    // ---- the destination installation: an empty Hub that already registered the same project by identity
    const destinationRepo = path.join(root, 'destination-repo');
    await exec('git', ['clone', '-q', sourceRepo, destinationRepo], { env });
    const destinationGit = runnerIn(destinationRepo);
    const destination = await HubRepository.open(new MemoryHubStorage(), { id: () => 'dst-' + String(++count), now: () => NOW });
    const destinationHubId = destination.defaultHubId();
    const destinationProject = await destination.hub(destinationHubId).saveProject({ name: 'App', projectPath: destinationRepo, gitRootPath: destinationRepo, defaultBranch: 'main', projectKey: 'app' });
    const destinationLogs: Logs = new Map();
    const attachments = new TaskAttachmentStore(path.join(root, 'dest-attachments'));
    const worktreeReady: Array<{ taskId: string; path: string }> = [];
    const importer = createTransferImporter({
      hubs: destination,
      uploads: { require: async () => archive, discard: async () => {} },
      boards: new BoardAdministration({ hubs: destination, revisions: new Revisions() }),
      projects: { register: async () => { throw new Error('the project is already registered'); } },
      sessions: persistence(destinationLogs), attachments,
      questions: { projections: { save: async () => {}, remove: async () => true }, drafts: { save: async () => {}, remove: async () => true }, revisions: { save: async () => {}, remove: async () => true }, answerFiles: new TaskAttachmentStore(path.join(root, 'dest-answers')) },
      revisionsStore: { save: async () => {} },
      git: {
        runnerFor: async () => destinationGit,
        createWorktree: async (taskId, input) => {
          const target = path.join(root, 'destination-worktrees', taskId);
          await mkdir(path.dirname(target), { recursive: true });
          const made = await destinationGit(['worktree', 'add', target, input.branch]);
          if (made.exitCode !== 0) throw new Error(made.stderr);
          return { path: target };
        },
      },
      onWorktreeReady: async (taskId, worktreePath) => { worktreeReady.push({ taskId, path: worktreePath }); },
      scratchDir: path.join(root, 'import-scratch'), progress: new TransferProgressRegistry(), ids: () => 'scratch-' + String(++count),
    });

    const plan = await importer.read({ hubId: destinationHubId, uploadId: 'export.zip' });
    expect(plan.entries).toEqual([expect.objectContaining({ name: 'Delivery', destination: 'create', level: 'tasks', taskCount: 1, conversationCount: 2, branchCount: 1 })]);
    expect(plan.projects).toEqual([expect.objectContaining({ key: 'app', taskCount: 1, match: { projectId: destinationProject.id, name: 'App' } })]);

    const result = await importer.apply({ hubId: destinationHubId, uploadId: 'export.zip', decisions: [], projects: [] });
    expect(result.outcomes).toEqual([expect.objectContaining({ name: 'Delivery', status: 'created' })]);
    expect(result.tasks).toEqual([expect.objectContaining({ taskId: 'task-1', status: 'imported', conversations: 2, worktree: true, branch: expect.objectContaining({ status: 'created', name: 'feature' }) })]);

    const hub = destination.requireHub(destinationHubId);
    const imported = hub.tasks.find(task => task.id === 'task-1')!;
    expect(imported).toMatchObject({ title: 'Ship it', description: 'Details', columnId: 'backlog', projectId: destinationProject.id, sessionIds: ['s-main', 's-sub'], closedSessionIds: ['s-main', 's-sub'] });
    expect(imported.autoMode).toBeUndefined();
    expect(imported.worktree).toMatchObject({ branch: 'feature', status: 'ready' });
    expect(hub.notes.map(note => note.content)).toEqual(['remember']);
    expect(destinationLogs.get('s-main')!.events).toEqual(sourceLogs.get('s-main')!.events);
    expect(destinationLogs.get('s-sub')!.events).toEqual(sourceLogs.get('s-sub')!.events);
    expect(Buffer.from(await attachments.read('task-1', { id: 'att-1', name: 'spec.bin', bytes: 6 })).toString()).toBe('abcdef');
    expect((await destinationGit(['rev-parse', 'refs/heads/feature'])).stdout.trim()).toBe(tip);
    expect(worktreeReady).toHaveLength(1);
  });

  it('reads a configuration-only archive back as boards with no tasks', async () => {
    const source = await HubRepository.open(new MemoryHubStorage(), { id: () => 'src-' + String(++count), now: () => NOW });
    const hubId = source.defaultHubId();
    const admin = new BoardAdministration({ hubs: source, revisions: new Revisions() });
    const created = await admin.importBoards({ hubId, entries: [{ name: 'Delivery', destination: 'create', targetBoardId: null, copyName: null, workflowYaml: FLOW, presetMode: null, projectScope: undefined, stageIdentities: null }] });
    const boardId = (created.outcomes[0] as { boardId: string }).boardId;
    const exporter = createTransferExporter({
      hubs: source, sessions: { isIdle: async () => true }, persistence: persistence(new Map()), lineageOf: async () => [],
      git: { runnerFor: async () => undefined, isDirty: async () => false, defaultBranch: () => null },
      attachments: { openRead: async () => Readable.from([]) },
      questions: { projections: { load: () => undefined }, drafts: { load: () => undefined }, revisions: { load: () => undefined }, listAnswerFiles: async () => [], openAnswerFile: async () => Readable.from([]) },
      revisions: { load: async () => undefined }, scratchDir: path.join(root, 'scratch'), progress: new TransferProgressRegistry(),
    });
    const opened = await exporter.openExport({ hubId, boards: [{ boardId, level: 'config' }], categories: ALL, confirmDirty: false, progressId: 'e' });
    const complete = path.join(root, 'complete.zip');
    await pipeline(opened.stream, createWriteStream(complete));
    const destination = await HubRepository.open(new MemoryHubStorage(), { id: () => 'dst-' + String(++count), now: () => NOW });
    const importer = createTransferImporter({
      hubs: destination, uploads: { require: async () => complete, discard: async () => {} }, boards: new BoardAdministration({ hubs: destination, revisions: new Revisions() }),
      projects: { register: async () => { throw new Error('unused'); } }, sessions: persistence(new Map()), attachments: new TaskAttachmentStore(path.join(root, 'a')),
      questions: { projections: { save: async () => {}, remove: async () => true }, drafts: { save: async () => {}, remove: async () => true }, revisions: { save: async () => {}, remove: async () => true }, answerFiles: new TaskAttachmentStore(path.join(root, 'b')) },
      revisionsStore: { save: async () => {} }, git: { runnerFor: async () => undefined, createWorktree: async () => { throw new Error('unused'); } }, scratchDir: path.join(root, 'sc'),
    });
    const plan = await importer.read({ hubId: destination.defaultHubId(), uploadId: 'x' });
    expect(plan.entries).toEqual([expect.objectContaining({ name: 'Delivery', destination: 'create', level: 'config', taskCount: 0 })]);
  });
});

describe('export then import of a whole Hub shape', () => {
  /** A Hub with two boards, two tasks, a note each, a schedule and a plan, built through the real writers. */
  async function sourceHub() {
    const dir = path.join(root, 'plain-source');
    await mkdir(dir, { recursive: true });
    const hubs = await HubRepository.open(new MemoryHubStorage(), { id: () => 'src-' + String(++count), now: () => NOW });
    const hubId = hubs.defaultHubId();
    const project = await hubs.hub(hubId).saveProject({ name: 'Plain', projectPath: dir, projectKey: 'plain' });
    const admin = new BoardAdministration({ hubs, revisions: new Revisions() });
    const created = await admin.importBoards({ hubId, entries: ['Alpha', 'Beta'].map(name => ({ name, destination: 'create' as const, targetBoardId: null, copyName: null, workflowYaml: FLOW, presetMode: null, projectScope: undefined, stageIdentities: null })) });
    const [alpha, beta] = created.outcomes.map(item => (item as { boardId: string }).boardId) as [string, string];
    const task = (id: string, boardId: string): HubTask => ({ id, boardId, projectId: project.id, title: 'Task ' + id, description: 'About ' + id, columnId: 'backlog', position: 1, sessionIds: [], closedSessionIds: [], effectiveCwd: dir, worktree: null, operation: null, createdAt: NOW, updatedAt: NOW });
    await hubs.hub(hubId).transact(draft => {
      draft.tasks.push(task('t-alpha', alpha), task('t-beta', beta));
      draft.notes.push({ id: 'n-alpha', taskId: 't-alpha', content: 'alpha note', createdAt: NOW, updatedAt: NOW }, { id: 'n-beta', taskId: 't-beta', content: 'beta note', createdAt: NOW, updatedAt: NOW });
      draft.schedules = [{ id: 'sch-1', title: 'Nightly', prompt: 'Run', cron: '0 3 * * *', timeZone: 'UTC', projectId: project.id, newConversation: true, archiveWhenIdle: false, enabled: true, createdAt: NOW, updatedAt: NOW }];
      draft.coordination = { plans: [{ id: 'plan-1', ownerTaskId: 't-alpha', boardId: alpha, projectId: project.id, state: 'draft', revision: 1, members: ['t-alpha', 't-beta'], gates: [], createdAt: NOW, updatedAt: NOW }], entries: [], releases: [] } as never;
    });
    const exporter = createTransferExporter({
      hubs, sessions: { isIdle: async () => true }, persistence: persistence(new Map()), lineageOf: async () => [],
      git: { runnerFor: async () => undefined, isDirty: async () => false, defaultBranch: () => null },
      attachments: { openRead: async () => Readable.from([]) },
      questions: { projections: { load: () => undefined }, drafts: { load: () => undefined }, revisions: { load: () => undefined }, listAnswerFiles: async () => [], openAnswerFile: async () => Readable.from([]) },
      revisions: { load: async () => undefined }, scratchDir: path.join(root, 'plain-scratch'), progress: new TransferProgressRegistry(),
    });
    const opened = await exporter.openExport({ hubId, boards: [{ boardId: alpha, level: 'tasks' }, { boardId: beta, level: 'tasks' }], categories: ALL, confirmDirty: false, progressId: 'plain-export' });
    const archive = path.join(root, 'plain.zip');
    await pipeline(opened.stream, createWriteStream(archive));
    return { archive, alpha, beta };
  }

  async function destinationHub(archive: string) {
    const dir = path.join(root, 'plain-destination');
    await mkdir(dir, { recursive: true });
    const hubs = await HubRepository.open(new MemoryHubStorage(), { id: () => 'dst-' + String(++count), now: () => NOW });
    const hubId = hubs.defaultHubId();
    const project = await hubs.hub(hubId).saveProject({ name: 'Plain', projectPath: dir, projectKey: 'plain' });
    const importer = createTransferImporter({
      hubs: { requireHub: id => hubs.requireHub(id), hub: id => hubs.hub(id), allTaskIds: () => new Set(hubs.hubViews().flatMap(hub => hub.tasks.map(task => task.id))) },
      uploads: { require: async () => archive, discard: async () => {} },
      boards: new BoardAdministration({ hubs, revisions: new Revisions() }),
      projects: { register: async () => { throw new Error('unused'); } }, sessions: persistence(new Map()), attachments: new TaskAttachmentStore(path.join(root, 'plain-att')),
      questions: { projections: { save: async () => {}, remove: async () => true }, drafts: { save: async () => {}, remove: async () => true }, revisions: { save: async () => {}, remove: async () => true }, answerFiles: new TaskAttachmentStore(path.join(root, 'plain-ans')) },
      revisionsStore: { save: async () => {} }, git: { runnerFor: async () => undefined, createWorktree: async () => { throw new Error('unused'); } }, scratchDir: path.join(root, 'plain-import-scratch'),
    });
    return { hubs, hubId, project, importer };
  }

  it('lands two boards, their tasks and notes, a disabled schedule, and a plan in an empty Hub', async () => {
    const { archive } = await sourceHub();
    const { hubs, hubId, project, importer } = await destinationHub(archive);
    const result = await importer.apply({ hubId, uploadId: 'plain.zip', decisions: [], projects: [] });
    expect(result.outcomes.map(item => [item.name, item.status])).toEqual([['Alpha', 'created'], ['Beta', 'created']]);
    expect(result.tasks.map(item => [item.taskId, item.status])).toEqual([['t-alpha', 'imported'], ['t-beta', 'imported']]);
    expect(result.schedules).toEqual([expect.objectContaining({ id: 'sch-1', status: 'imported' })]);
    expect(result.plans).toEqual([expect.objectContaining({ id: 'plan-1', status: 'imported' })]);
    const hub = hubs.requireHub(hubId);
    const names = hub.boards.map(board => board.name);
    expect(names).toContain('Alpha');
    expect(names).toContain('Beta');
    expect(names.filter(name => name === 'Alpha' || name === 'Beta')).toHaveLength(2);
    expect(hub.tasks.map(task => [task.id, hub.boards.find(board => board.id === task.boardId)?.name, task.projectId === project.id])).toEqual([['t-alpha', 'Alpha', true], ['t-beta', 'Beta', true]]);
    expect(hub.notes.map(note => note.content).sort()).toEqual(['alpha note', 'beta note']);
    expect(hub.schedules).toEqual([expect.objectContaining({ id: 'sch-1', enabled: false, projectId: project.id })]);
    expect(hub.coordination?.plans).toEqual([expect.objectContaining({ id: 'plan-1', members: ['t-alpha', 't-beta'], projectId: project.id })]);
  });

  it('imports the same archive a second time without touching anything that landed', async () => {
    const { archive } = await sourceHub();
    const { hubs, hubId, importer } = await destinationHub(archive);
    await importer.apply({ hubId, uploadId: 'plain.zip', decisions: [], projects: [] });
    const first = structuredClone(hubs.requireHub(hubId));
    const plan = await importer.read({ hubId, uploadId: 'plain.zip' });
    expect(plan.entries.every(entry => entry.destination === 'blocked' && entry.blockReason === 'name-conflict')).toBe(true);
    const again = await importer.apply({ hubId, uploadId: 'plain.zip', decisions: plan.entries.map(entry => ({ name: entry.name, settlement: 'skip' as const })), projects: [] });
    expect(again.outcomes.every(item => item.status === 'skipped')).toBe(true);
    expect(again.tasks.map(item => [item.taskId, item.status])).toEqual([['t-alpha', 'skipped'], ['t-beta', 'skipped']]);
    const after = hubs.requireHub(hubId);
    expect(after.tasks).toEqual(first.tasks);
    expect(after.notes).toEqual(first.notes);
    expect(after.boards).toEqual(first.boards);
    expect(after.schedules).toEqual(first.schedules);
    expect(after.coordination).toEqual(first.coordination);
  });

  it('imports into a Hub that already holds one of the tasks, and leaves that task as it was', async () => {
    const { archive, alpha } = await sourceHub();
    const { hubs, hubId, project, importer } = await destinationHub(archive);
    const own = await new BoardAdministration({ hubs, revisions: new Revisions() }).importBoards({ hubId, entries: [{ name: 'Alpha', destination: 'create', targetBoardId: null, copyName: null, workflowYaml: FLOW, presetMode: null, projectScope: undefined, stageIdentities: null }] });
    const ownBoard = (own.outcomes[0] as { boardId: string }).boardId;
    await hubs.hub(hubId).transact(draft => {
      draft.tasks.push({ id: 't-alpha', boardId: ownBoard, projectId: project.id, title: 'Mine already', description: 'keep me', columnId: 'backlog', position: 1, sessionIds: [], closedSessionIds: [], effectiveCwd: path.join(root, 'plain-destination'), worktree: null, operation: null, createdAt: NOW, updatedAt: NOW } as HubTask);
    });
    const before = structuredClone(hubs.requireHub(hubId).tasks.find(task => task.id === 't-alpha'));
    const plan = await importer.read({ hubId, uploadId: 'plain.zip' });
    const result = await importer.apply({ hubId, uploadId: 'plain.zip', decisions: plan.entries.filter(entry => entry.destination === 'blocked').map(entry => ({ name: entry.name, settlement: 'copy' as const, copyName: entry.name + ' (copy)' })), projects: [] });
    expect(result.tasks.find(item => item.taskId === 't-alpha')).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/already exists/) });
    expect(result.tasks.find(item => item.taskId === 't-beta')).toMatchObject({ status: 'imported' });
    expect(hubs.requireHub(hubId).tasks.find(task => task.id === 't-alpha')).toEqual(before);
    expect(hubs.requireHub(hubId).notes.filter(note => note.taskId === 't-alpha')).toEqual([]);
    void alpha;
  });
});
