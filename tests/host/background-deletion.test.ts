import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fixture, taskWithConversation } from './helpers.js';
import { KanbanApp } from '../../src/host/app.js';
import { HubRepository } from '../../src/host/hub-repository.js';
import { HubStateSchema } from '../../src/domain/hub-schema.js';
import { KanbanError } from '../../src/shared/errors.js';

let active: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { for (const value of active.splice(0)) await value.close(); });
async function setup() { const value = await fixture(); active.push(value); return value; }

function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }

async function worktreeTask(f: Awaited<ReturnType<typeof setup>>, title: string, projectId = f.project.id) {
  const task = await f.app.createTask({ projectId, title, description: '' });
  const root = path.join(f.root, 'trees', title.replace(/\s+/g, '-'));
  await f.app.command({ type: 'worktree.create', taskId: task.id, mode: 'new', path: root, branchName: 'task/' + title.replace(/\s+/g, '-'), sourceBranch: 'main' });
  return { task: f.store.requireTask(task.id), root };
}

async function bindSecondTask(f: Awaited<ReturnType<typeof setup>>, id: string, root: string): Promise<void> {
  const source = f.store.requireTask(f.store.snapshot().tasks[0]!.id);
  await f.store.transact(draft => { draft.tasks.push({
    ...structuredClone(source), id, title: 'Other binding', sessionIds: [], closedSessionIds: [],
    worktree: { path: root, branch: 'task/other', owned: true, status: 'ready' }, effectiveCwd: path.join(root, 'apps', 'web'),
  }); });
}

/** Hold the repository lane at native archiving so a later admission can be observed before it runs. */
async function occupyLane(f: Awaited<ReturnType<typeof setup>>) {
  const blocker = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Lane blocker', description: '' });
  const gate = deferred();
  const archive = f.sessions.archive.bind(f.sessions);
  f.sessions.archive = async (id: string) => { await gate.promise; return archive(id); };
  await f.app.command({ type: 'task.delete', taskId: blocker.id, confirmed: true, expectedWorktreePath: null });
  await expect.poll(() => f.store.requireTask(blocker.id).operation?.phase, { timeout: 5000 }).toBe('archiving');
  return { release: () => { f.sessions.archive = archive; gate.resolve(); } };
}

describe('background destructive commands', () => {
  it('returns after admission and completes the deletion from the queue', async () => {
    const f = await setup();
    const lane = await occupyLane(f);
    const task = await f.app.createTask({ projectId: f.project.id, title: 'Queued delete', description: '' });
    await f.app.command({ type: 'task.delete', taskId: task.id, confirmed: true, expectedWorktreePath: null });
    expect(f.store.requireTask(task.id).operation?.phase).toBe('queued');
    expect(f.sessions.archived).toEqual([]);
    // A queued operation has not settled, so the record carries no worktree outcome yet.
    expect((f.store.requireTask(task.id).history ?? []).filter(entry => entry.kind === 'worktree')).toEqual([]);
    lane.release();
    await f.app.worktrees.settle();
    expect(f.store.snapshot().tasks.some(value => value.id === task.id)).toBe(false);
  });

  it('records a queued preflight failure instead of rejecting the command', async () => {
    const f = await setup();
    const { task, root } = await worktreeTask(f, 'Discard admission');
    f.git.trees.set(root, { path: root, branch: 'task/Discard-admission', dirty: true, commonDirectory: path.join(f.gitRoot, '.git') });
    await f.app.command({ type: 'task.delete', taskId: task.id, confirmed: true, expectedWorktreePath: root });
    expect(f.store.requireTask(task.id).operation).not.toBeNull();
    expect(f.git.removed).toEqual([]);
    await f.app.worktrees.settle();
    const failed = f.store.requireTask(task.id);
    expect(failed.operation?.phase).toBe('failed');
    expect(failed.operation?.error?.code).toBe('DISCARD_REQUIRED');
    expect(failed.worktree?.path).toBe(root);
    expect(f.git.removed).toEqual([]);
  });

  it('deletes a checkout shared with another task without force and leaves that binding alone', async () => {
    const f = await setup();
    const { task, root } = await worktreeTask(f, 'Shared delete');
    await bindSecondTask(f, 'other-binding', root);
    await bindSecondTask(f, 'third-binding', root);
    await f.app.command({ type: 'task.delete', taskId: task.id, confirmed: true, expectedWorktreePath: root });
    await f.app.worktrees.settle();
    expect(f.store.snapshot().tasks.some(value => value.id === task.id)).toBe(false);
    // The other bindings are left exactly as they were: no rewrite, no error mark,
    // and no effective-directory change, even though the checkout is gone.
    for (const id of ['other-binding', 'third-binding']) {
      const other = f.store.requireTask(id);
      expect(other.worktree).toMatchObject({ path: root, status: 'ready' });
      expect(other.worktree?.error).toBeUndefined();
      expect(other.effectiveCwd).toBe(path.join(root, 'apps', 'web'));
    }
    expect(f.git.removed).toEqual([root]);
  });

  it('refuses force while another task operates on the same checkout', async () => {
    const f = await setup();
    const { task, root } = await worktreeTask(f, 'Force active');
    await bindSecondTask(f, 'active-binding', root);
    await f.store.transact(draft => {
      draft.tasks.find(value => value.id === 'active-binding')!.operation = {
        id: 'active-op', request: { kind: 'delete', discardChanges: false }, phase: 'waiting', targetPath: root,
        previousDirectories: {}, switchedSessionIds: [], archivedSessionIds: [], gitCompleted: false, createdAt: new Date().toISOString(),
      };
    });
    await f.app.command({ type: 'worktree.remove', taskId: task.id, confirmed: true, expectedWorktreePath: root, force: true });
    await f.app.worktrees.settle();
    const refused = f.store.requireTask(task.id).operation!;
    expect(refused.phase).toBe('failed');
    expect(refused.error?.code).toBe('OPERATION_PENDING');
    expect(f.git.removed).toEqual([]);
    expect((await f.store.requireTask('active-binding')).worktree?.status).toBe('ready');
    await f.store.transact(draft => { draft.tasks.find(value => value.id === 'active-binding')!.operation = null; });
    await f.app.command({ type: 'worktree.remove', taskId: task.id, confirmed: true, expectedWorktreePath: root, force: true });
    await f.app.worktrees.settle();
    expect(f.git.removed).toEqual([root]);
    // Worktree-only removal keeps the task and clears its binding.
    expect(f.store.requireTask(task.id).worktree).toBeNull();
  });

  it('force still requires the separate discard consent', async () => {
    const f = await setup();
    const { task, root } = await worktreeTask(f, 'Force dirty');
    await bindSecondTask(f, 'other-binding', root);
    f.git.trees.set(root, { path: root, branch: 'task/Force-dirty', dirty: true, commonDirectory: path.join(f.gitRoot, '.git') });
    await f.app.command({ type: 'worktree.remove', taskId: task.id, confirmed: true, expectedWorktreePath: root, force: true });
    await f.app.worktrees.settle();
    const failed = f.store.requireTask(task.id).operation!;
    expect(failed.phase).toBe('failed');
    expect(failed.error?.code).toBe('DISCARD_REQUIRED');
    expect(f.git.removed).toEqual([]);
  });

  it('force removes a shared checkout while retaining the task and marking affected bindings', async () => {
    const f = await setup();
    const { task, root } = await worktreeTask(f, 'Force remove');
    await bindSecondTask(f, 'other-binding', root);
    await f.app.command({ type: 'worktree.remove', taskId: task.id, confirmed: true, expectedWorktreePath: root });
    await f.app.worktrees.settle();
    expect(f.store.requireTask(task.id).operation?.error?.code).toBe('SHARED_WORKTREE');
    await f.app.command({ type: 'worktree.remove', taskId: task.id, confirmed: true, expectedWorktreePath: root, force: true });
    await f.app.worktrees.settle();
    const current = f.store.requireTask(task.id);
    expect(current.operation).toBeNull();
    expect(current.worktree).toBeNull();
    expect(current.effectiveCwd).toBe(f.project.projectPath);
    const other = f.store.requireTask('other-binding');
    expect(other.worktree?.status).toBe('error');
    expect(other.worktree?.error?.code).toBe('WORKTREE_REMOVED');
    expect(f.git.removed).toEqual([root]);
  });

  it('marks an affected binding that lives in another Hub', async () => {
    const f = await setup();
    const { task, root } = await worktreeTask(f, 'Force cross hub');
    const created = await f.app.command({ type: 'hub.create', name: 'Second' });
    const hubId = f.hubs.list().find(hub => hub.name === 'Second')!.id;
    void created;
    await f.hubs.hub(hubId).addBoard('Other board');
    const project = await f.hubs.hub(hubId).saveProject({ name: 'Other project', projectPath: f.projectPath, gitRootPath: f.gitRoot });
    const other = await f.hubs.hub(hubId).createTask({ projectId: project.id, title: 'Cross hub binding', description: '' });
    await f.hubs.hub(hubId).transact(draft => {
      const value = draft.tasks.find(item => item.id === other.id)!;
      value.worktree = { path: root, branch: 'task/cross', owned: true, status: 'ready' };
      value.effectiveCwd = path.join(root, 'apps', 'web');
    });
    await f.app.command({ type: 'worktree.remove', taskId: task.id, confirmed: true, expectedWorktreePath: root, force: true });
    await f.app.worktrees.settle();
    const marked = f.hubs.requireTask(other.id).task;
    expect(marked.worktree?.status).toBe('error');
    expect(marked.worktree?.error?.details).toMatchObject({ removedByTaskId: task.id });
  });

  it('clears a binding whose checkout was removed externally', async () => {
    const f = await setup();
    const task = await f.app.createTask({ projectId: f.project.id, title: 'Removed binding', description: '' });
    const missing = path.join(f.root, 'trees', 'already-gone');
    await f.store.transact(draft => {
      const value = draft.tasks.find(item => item.id === task.id)!;
      value.worktree = { path: missing, branch: 'task/gone', owned: true, status: 'error', error: { code: 'WORKTREE_REMOVED', message: 'Removed externally.' } };
      value.effectiveCwd = path.join(missing, 'apps', 'web');
    });
    await f.app.command({ type: 'worktree.remove', taskId: task.id, confirmed: true, expectedWorktreePath: missing });
    await f.app.worktrees.settle();
    const current = f.store.requireTask(task.id);
    expect(current.worktree).toBeNull();
    expect(current.operation).toBeNull();
    expect(current.effectiveCwd).toBe(f.project.projectPath);
  });

  it('removes every incident relation of the deleted card and keeps the unrelated ones', async () => {
    const f = await setup();
    const epic = await f.app.createTask({ projectId: f.project.id, title: 'Relation epic', description: '' });
    const child = await f.app.createTask({ projectId: f.project.id, title: 'Relation child', description: '' });
    const left = await f.app.createTask({ projectId: f.project.id, title: 'Relation left', description: '' });
    const right = await f.app.createTask({ projectId: f.project.id, title: 'Relation right', description: '' });
    await f.store.createRelations([
      // Two relations the deleted card takes part in: a directed one it owns and a
      // symmetric one where it is only one endpoint. Both must go with the card.
      { type: 'epic', from: epic.id, to: child.id },
      { type: 'related', from: epic.id, to: right.id },
      // One relation between two cards that remain, which must survive untouched.
      { type: 'related', from: left.id, to: right.id },
    ]);
    await f.app.command({ type: 'task.delete', taskId: epic.id, confirmed: true, expectedWorktreePath: null });
    await f.app.worktrees.settle();
    const stored = f.hubs.requireHub(f.hub.id);
    expect(stored.tasks.some(value => value.id === epic.id)).toBe(false);
    // Both relations that named the deleted card had to go with it; the pair between
    // cards that remain survives untouched.
    expect(stored.relations).toHaveLength(1);
    expect(stored.relations?.[0]).toMatchObject({ type: 'related', from: left.id, to: right.id });
    expect(HubStateSchema.safeParse(stored).success).toBe(true);
  });
  it('persists queued operations and worktree errors across a reload', async () => {
    const f = await setup();
    const task = await f.app.createTask({ projectId: f.project.id, title: 'Reload additions', description: '' });
    await f.store.transact(draft => {
      const value = draft.tasks.find(item => item.id === task.id)!;
      value.worktree = { path: '/tree', branch: 'feature', owned: true, status: 'error', error: { code: 'WORKTREE_REMOVED', message: 'Removed externally.' } };
      value.operation = {
        id: 'queued-reload', request: { kind: 'delete', discardChanges: false, expectedWorktreePath: '/tree' }, phase: 'queued',
        previousDirectories: {}, switchedSessionIds: [], archivedSessionIds: [], gitCompleted: false, createdAt: new Date().toISOString(),
      };
    });
    const reopened = await HubRepository.open(f.storage);
    try {
      const loaded = reopened.requireTask(task.id).task;
      expect(loaded.operation?.phase).toBe('queued');
      expect(loaded.worktree?.status).toBe('error');
      expect(loaded.worktree?.error?.code).toBe('WORKTREE_REMOVED');
    } finally { await reopened.close(); }
  });

  it('keeps an in-progress deletion resumable when the app closes', async () => {
    const f = await setup();
    const task = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Close mid delete', description: '' });
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    const archive = f.sessions.archive.bind(f.sessions);
    f.sessions.archive = async (id: string) => { await gate; return archive(id); };
    await f.app.command({ type: 'task.delete', taskId: task.id, confirmed: true, expectedWorktreePath: null });
    await expect.poll(() => f.store.requireTask(task.id).operation?.phase, { timeout: 5000 }).toBe('archiving');
    const closing = f.app.close();
    release();
    await closing;
    expect(f.store.snapshot().tasks).toHaveLength(1);
    expect(f.store.requireTask(task.id).operation?.phase).toBe('queued');
    f.sessions.archive = archive;
    const reopened = new KanbanApp(await HubRepository.open(f.storage), f.sessions, f.git, { probe: f.probe }, f.workspaces);
    await reopened.initialize();
    await reopened.worktrees.settle();
    expect(reopened.store.snapshot().tasks).toHaveLength(0);
    await reopened.close();
  });
});

describe('destructive admission and repository lanes', () => {
  it('admits a deletion and a worktree removal without inspecting Git or native conversations', async () => {
    const f = await setup();
    const { task, root } = await worktreeTask(f, 'No io admission');
    const { task: removal, root: removalRoot } = await worktreeTask(f, 'No io removal');
    const lane = await occupyLane(f);
    let ioCalls = 0;
    const inspect = f.git.inspect.bind(f.git);
    const projectDirectory = f.git.projectDirectory.bind(f.git);
    const isIdle = f.sessions.isIdle.bind(f.sessions);
    const topology = f.sessions.topology.bind(f.sessions);
    f.git.inspect = async (...args) => { ioCalls += 1; return inspect(...args); };
    f.git.projectDirectory = async (...args) => { ioCalls += 1; return projectDirectory(...args); };
    f.sessions.isIdle = async (id: string) => { ioCalls += 1; return isIdle(id); };
    f.sessions.topology = async (...args) => { ioCalls += 1; return topology(...args); };
    await f.app.command({ type: 'task.delete', taskId: task.id, confirmed: true, expectedWorktreePath: root });
    await f.app.command({ type: 'worktree.remove', taskId: removal.id, confirmed: true, expectedWorktreePath: removalRoot });
    expect(f.store.requireTask(task.id).operation?.phase).toBe('queued');
    expect(f.store.requireTask(removal.id).operation?.phase).toBe('queued');
    expect(ioCalls).toBe(0);
    lane.release();
    await f.app.worktrees.settle();
    expect(f.store.snapshot().tasks.some(value => value.id === task.id)).toBe(false);
    const retained = f.store.requireTask(removal.id);
    expect(retained.operation).toBeNull();
    expect(retained.worktree).toBeNull();
    expect(f.git.removed).toContain(removalRoot);
  });

  it('fails the queued preflight when the binding changed after confirmation', async () => {
    const f = await setup();
    const { task, root } = await worktreeTask(f, 'Moved binding');
    const replacement = path.join(f.root, 'trees', 'replacement');
    await mkdir(path.join(replacement, 'apps', 'web'), { recursive: true });
    const lane = await occupyLane(f);
    await f.app.command({ type: 'task.delete', taskId: task.id, confirmed: true, expectedWorktreePath: root });
    await f.store.transact(draft => {
      const value = draft.tasks.find(item => item.id === task.id)!;
      value.worktree = { ...value.worktree!, path: replacement, branch: 'task/replacement' };
    });
    lane.release();
    await f.app.worktrees.settle();
    const failed = f.store.requireTask(task.id).operation!;
    expect(failed.phase).toBe('failed');
    expect(failed.error?.code).toBe('WORKTREE_CHANGED');
    expect(failed.gitCompleted).toBe(false);
    expect(f.git.removed).toEqual([]);
    expect(f.store.requireTask(task.id).worktree?.path).toBe(replacement);
    // A journal that never settled its checkout keeps the strict comparison: the
    // retry is refused again and still writes and archives nothing.
    const archivedBefore = [...f.sessions.archived];
    await expect(f.app.command({ type: 'operation.retry', taskId: task.id })).rejects.toMatchObject({ code: 'WORKTREE_CHANGED' });
    expect(f.git.removed).toEqual([]);
    expect(f.sessions.archived).toEqual(archivedBefore);
    expect(f.store.requireTask(task.id).worktree?.path).toBe(replacement);
  });

  it('resumes a waiting deletion after its conversations settle', async () => {
    const f = await setup();
    const task = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Waiting delete', description: '' });
    f.sessions.busy.add(task.sessionIds[0]!);
    await f.app.command({ type: 'task.delete', taskId: task.id, confirmed: true, expectedWorktreePath: null });
    await f.app.worktrees.settle();
    expect(f.store.requireTask(task.id).operation?.phase).toBe('waiting');
    expect(f.sessions.archived).toEqual([]);
    f.sessions.busy.clear();
    await f.app.worktrees.resumePending();
    await f.app.worktrees.settle();
    expect(f.store.snapshot().tasks.some(value => value.id === task.id)).toBe(false);
    expect(f.sessions.archived).toEqual(task.sessionIds);
  });

  it('runs deletions in different repositories concurrently and keeps one repository serial', async () => {
    const f = await setup();
    const secondRoot = path.join(f.root, 'repo-two');
    const secondProjectPath = path.join(secondRoot, 'apps', 'web');
    await mkdir(secondProjectPath, { recursive: true });
    const second = await f.store.saveProject({ name: 'Second', projectPath: secondProjectPath, gitRootPath: secondRoot });
    const first = await taskWithConversation(f.app, { projectId: f.project.id, title: 'First repo', description: '' });
    const sibling = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Same repo', description: '' });
    const other = await taskWithConversation(f.app, { projectId: second.id, title: 'Second repo', description: '' });
    const archive = f.sessions.archive.bind(f.sessions);
    const releases: Array<() => void> = [];
    f.sessions.archive = async (id: string) => { await new Promise<void>(resolve => { releases.push(resolve); }); return archive(id); };
    await f.app.command({ type: 'task.delete', taskId: first.id, confirmed: true, expectedWorktreePath: null });
    await f.app.command({ type: 'task.delete', taskId: sibling.id, confirmed: true, expectedWorktreePath: null });
    await f.app.command({ type: 'task.delete', taskId: other.id, confirmed: true, expectedWorktreePath: null });
    await expect.poll(() => f.store.requireTask(first.id).operation?.phase, { timeout: 5000 }).toBe('archiving');
    await expect.poll(() => f.store.requireTask(other.id).operation?.phase, { timeout: 5000 }).toBe('archiving');
    // A different repository runs in parallel; the same repository waits for its lane.
    expect(f.store.requireTask(sibling.id).operation?.phase).toBe('queued');
    f.sessions.archive = archive;
    for (const release of releases.splice(0)) release();
    await f.app.worktrees.settle();
    expect(f.store.snapshot().tasks).toHaveLength(0);
  });

  it('keeps a confirmed transition when a destructive command is rejected', async () => {
    const f = await setup();
    const task = await f.app.createTask({ projectId: f.project.id, title: 'Pending transition', description: '' });
    const pending = { id: 'pending-1', fromColumnId: task.columnId, columnId: task.columnId, mode: 'move' as const, status: 'failed' as const };
    await f.store.transact(draft => { draft.tasks.find(value => value.id === task.id)!.pendingTransition = pending; });
    // A target that no longer matches the binding rejects the command before any state is cleared.
    await expect(f.app.command({ type: 'task.delete', taskId: task.id, confirmed: true, expectedWorktreePath: '/different' })).rejects.toMatchObject({ code: 'WORKTREE_CHANGED' });
    expect(f.store.requireTask(task.id).pendingTransition).toMatchObject({ id: 'pending-1' });
    // An unresolved operation of another kind rejects it the same way.
    await f.store.transact(draft => {
      const value = draft.tasks.find(item => item.id === task.id)!;
      value.operation = { id: 'create-op', request: { kind: 'create', mode: 'new', path: '/tree', branchName: 'feature' }, phase: 'waiting', previousDirectories: {}, switchedSessionIds: [], archivedSessionIds: [], gitCompleted: false, createdAt: new Date().toISOString() };
    });
    await expect(f.app.command({ type: 'task.delete', taskId: task.id, confirmed: true, expectedWorktreePath: null })).rejects.toMatchObject({ code: 'CONTEXT_OPERATION_PENDING' });
    expect(f.store.requireTask(task.id).pendingTransition).toMatchObject({ id: 'pending-1' });
    expect(f.store.requireTask(task.id).operation?.id).toBe('create-op');
  });

  it('records a failed retry when admission is rejected', async () => {
    const f = await setup();
    const { task, root } = await worktreeTask(f, 'Retry stale');
    f.git.trees.set(root, { path: root, branch: 'task/Retry-stale', dirty: true, commonDirectory: path.join(f.gitRoot, '.git') });
    await f.app.command({ type: 'task.delete', taskId: task.id, confirmed: true, expectedWorktreePath: root });
    await f.app.worktrees.settle();
    expect(f.store.requireTask(task.id).operation?.phase).toBe('failed');
    expect(f.store.requireTask(task.id).operation?.error?.code).toBe('DISCARD_REQUIRED');
    const replacement = path.join(f.root, 'trees', 'retry-replacement');
    await mkdir(path.join(replacement, 'apps', 'web'), { recursive: true });
    await f.store.transact(draft => {
      const value = draft.tasks.find(item => item.id === task.id)!;
      value.worktree = { ...value.worktree!, path: replacement, branch: 'task/replacement' };
    });
    await expect(f.app.command({ type: 'operation.retry', taskId: task.id })).rejects.toMatchObject({ code: 'WORKTREE_CHANGED' });
    const after = f.store.requireTask(task.id).operation!;
    // The rejected retry leaves a recoverable failure, not a stuck waiting phase.
    expect(after.phase).toBe('failed');
    expect(after.error?.code).toBe('WORKTREE_CHANGED');
    expect(f.git.removed).toEqual([]);
    // One failed outcome for the original deletion and one for the rejected retry.
    const failures = (f.store.requireTask(task.id).history ?? []).filter(entry => entry.kind === 'worktree' && entry.action === 'failed');
    expect(failures).toHaveLength(2);
    expect(failures[1]).toMatchObject({ error: { code: 'WORKTREE_CHANGED' }, path: root });
  });

  it('refuses a new confirmation that would substitute the recorded target', async () => {
    const f = await setup();
    const { task, root } = await worktreeTask(f, 'Reconfirm stale');
    f.git.trees.set(root, { path: root, branch: 'task/Reconfirm-stale', dirty: true, commonDirectory: path.join(f.gitRoot, '.git') });
    await f.app.command({ type: 'task.delete', taskId: task.id, confirmed: true, expectedWorktreePath: root });
    await f.app.worktrees.settle();
    const failed = f.store.requireTask(task.id).operation!;
    expect(failed.phase).toBe('failed');
    const replacement = path.join(f.root, 'trees', 'reconfirm-replacement');
    await mkdir(path.join(replacement, 'apps', 'web'), { recursive: true });
    await f.store.transact(draft => {
      const value = draft.tasks.find(item => item.id === task.id)!;
      value.worktree = { ...value.worktree!, path: replacement, branch: 'task/replacement' };
    });
    await expect(f.app.command({ type: 'task.delete', taskId: task.id, confirmed: true, expectedWorktreePath: replacement })).rejects.toMatchObject({ code: 'OPERATION_TARGET_CHANGED' });
    const after = f.store.requireTask(task.id).operation!;
    expect(after.phase).toBe('failed');
    expect(after.request).toMatchObject({ expectedWorktreePath: root });
    expect(f.git.removed).toEqual([]);
  });

  it('resumes queued operations in creation order within a lane', async () => {
    const f = await setup();
    const second = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Second queued', description: '' });
    const first = await taskWithConversation(f.app, { projectId: f.project.id, title: 'First queued', description: '' });
    await f.store.transact(draft => {
      const queued = (id: string, createdAt: string) => ({ id, request: { kind: 'delete' as const, discardChanges: false, expectedWorktreePath: null }, phase: 'queued' as const, previousDirectories: {}, switchedSessionIds: [], archivedSessionIds: [], gitCompleted: false, createdAt });
      draft.tasks.find(item => item.id === first.id)!.operation = queued('op-first', '2026-01-01T00:00:00.000Z');
      draft.tasks.find(item => item.id === second.id)!.operation = queued('op-second', '2026-01-02T00:00:00.000Z');
    });
    await f.app.worktrees.resumePending();
    await f.app.worktrees.settle();
    // `first` was created last in wall-clock time but owns the earliest journal entry.

    expect(f.sessions.archived).toEqual([...first.sessionIds, ...second.sessionIds]);
    expect(f.store.snapshot().tasks).toHaveLength(0);
  });

  it('reads one conversation idleness only at the two authoritative gates', async () => {
    const f = await setup();
    const task = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Idle read count', description: '' });
    const sessionId = f.store.requireTask(task.id).sessionIds[0]!;
    await f.app.command({ type: 'task.delete', taskId: task.id, confirmed: true, expectedWorktreePath: null });
    await f.app.worktrees.settle();
    expect(f.store.snapshot().tasks.some(value => value.id === task.id)).toBe(false);
    expect(f.sessions.archived).toEqual([sessionId]);
    // One read decides that the pass may start; the other is the archive refusing an
    // active conversation. The adjacent pre-archive probe that duplicated it is gone.
    expect(f.sessions.idleReadCount(sessionId)).toBe(2);
  });

  it('waits instead of archiving a conversation that starts work before its turn', async () => {
    const f = await setup();
    const task = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Busy archive', description: '' });
    await f.app.command({ type: 'conversation.create', taskId: task.id });
    const sessionIds = f.store.requireTask(task.id).sessionIds;
    expect(sessionIds).toHaveLength(2);
    const first = sessionIds[0]!;
    const second = sessionIds[1]!;
    const archive = f.sessions.archive.bind(f.sessions);
    f.sessions.archive = async (id: string) => {
      // The first archive is the moment the second conversation starts new work.
      if (id === first) f.sessions.busy.add(second);
      return archive(id);
    };
    await f.app.command({ type: 'task.delete', taskId: task.id, confirmed: true, expectedWorktreePath: null });
    await f.app.worktrees.settle();
    expect(f.store.requireTask(task.id).operation?.phase).toBe('waiting');
    expect(f.sessions.archived).toEqual([first]);
    f.sessions.busy.delete(second);
    await f.app.command({ type: 'operation.retry', taskId: task.id });
    await f.app.worktrees.settle();
    expect(f.store.snapshot().tasks.some(value => value.id === task.id)).toBe(false);
    expect(f.sessions.archived).toEqual([first, second]);
  });

  it('stops an archive that was interrupted during its awaited idleness read', async () => {
    const f = await setup();
    const task = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Interrupted archive', description: '' });
    const sessionId = f.store.requireTask(task.id).sessionIds[0]!;
    let releaseIdle!: () => void;
    const idleHeld = new Promise<void>(resolve => { releaseIdle = resolve; });
    let archiveReadStarted!: () => void;
    const archiveRead = new Promise<void>(resolve => { archiveReadStarted = resolve; });
    let idleReads = 0;
    const isIdle = f.sessions.isIdle.bind(f.sessions);
    f.sessions.isIdle = async (id: string) => {
      idleReads += 1;
      // The pass gate reads once; the archive adapter's own idleness read is the second.
      if (idleReads === 2) { archiveReadStarted(); await idleHeld; }
      return isIdle(id);
    };
    await f.app.command({ type: 'task.delete', taskId: task.id, confirmed: true, expectedWorktreePath: null });
    await archiveRead;
    // The pass is cancelled while its archive sits inside the awaited idleness read.
    await f.app.command({ type: 'operation.cancel', taskId: task.id });
    releaseIdle();
    await f.app.worktrees.settle();
    // No durable archive and no archived-ID checkpoint for the interrupted pass.
    expect(f.sessions.archived).toEqual([]);
    expect(f.store.requireTask(task.id).operation?.archivedSessionIds).toEqual([]);
    // A retry resumes the journal and archives each conversation exactly once.
    f.sessions.isIdle = isIdle;
    await f.app.command({ type: 'operation.retry', taskId: task.id });
    await f.app.worktrees.settle();
    expect(f.sessions.archived).toEqual([sessionId]);
    expect(f.store.snapshot().tasks.some(value => value.id === task.id)).toBe(false);
  });

  it('deletes without any sharing scan, even for a foreign session whose directory is gone', async () => {
    const f = await setup();
    const task = await taskWithConversation(f.app, { projectId: f.project.id, title: 'No sharing scan', description: '' });
    const root = path.join(f.root, 'trees', 'No-sharing-scan');
    await f.app.command({ type: 'worktree.create', taskId: task.id, mode: 'new', path: root, branchName: 'task/no-sharing-scan', sourceBranch: 'main' });
    await bindSecondTask(f, 'other-binding', root);
    // A cold foreign session whose recorded directory would be inside the checkout
    // but no longer exists, plus one whose persisted directory points inside it.
    const own = new Set(f.store.requireTask(task.id).sessionIds);
    const gone = path.join(root, 'gone', 'apps', 'web');
    f.sessions.seedSubagent('outside-parent', 'stale-peer', gone);
    f.sessions.seedSubagent('outside-parent', 'persisted-peer', path.join(root, 'apps', 'web'));
    const topology = f.sessions.topology.bind(f.sessions);
    const directories = f.sessions.directory.bind(f.sessions);
    let scans = 0;
    let foreignReads = 0;
    f.sessions.topology = async (within?: string) => { if (within !== undefined) scans += 1; return topology(within); };
    f.sessions.directory = async (id: string) => { if (!own.has(id)) foreignReads += 1; return directories(id); };
    await f.app.command({ type: 'task.delete', taskId: task.id, confirmed: true, expectedWorktreePath: root });
    await f.app.worktrees.settle();
    expect(scans).toBe(0);
    expect(foreignReads).toBe(0);
    expect(f.store.snapshot().tasks.some(value => value.id === task.id)).toBe(false);
    expect(f.git.removed).toEqual([root]);
    expect(f.sessions.archived).toEqual([...own]);
    expect(f.sessions.dirs.get('stale-peer')).toBe(gone);
    expect(f.store.requireTask('other-binding').worktree?.status).toBe('ready');
  });
});

describe('resuming a settled destructive journal', () => {
  /** A registered, dirty external checkout with one attached conversation. */
  async function attachedTask(f: Awaited<ReturnType<typeof setup>>, title: string) {
    const task = await taskWithConversation(f.app, { projectId: f.project.id, title, description: '' });
    const sessionId = f.store.requireTask(task.id).sessionIds[0]!;
    const root = path.join(f.root, 'external', title.replace(/\s+/g, '-'));
    await mkdir(path.join(root, 'apps', 'web'), { recursive: true });
    await writeFile(path.join(root, 'apps', 'web', 'app.txt'), 'keep me\n');
    // Registered and dirty: any Git removal would need discard consent, so the retry
    // proves it never reaches one.
    f.git.trees.set(root, { path: root, branch: 'external', dirty: true, commonDirectory: path.join(f.gitRoot, '.git') });
    await f.app.command({ type: 'worktree.attach', taskId: task.id, path: root });
    // Count the directory returns a deletion may attempt from here on.
    const setCalls: string[] = [];
    const setDirectory = f.sessions.setDirectory.bind(f.sessions);
    f.sessions.setDirectory = async (id: string, directory: string) => { setCalls.push(id); return setDirectory(id, directory); };
    return { task, sessionId, root, setCalls };
  }
  /** Fail the first native archive attempt, then let the port recover. */
  function transientArchiveFailure(f: Awaited<ReturnType<typeof setup>>) {
    const archive = f.sessions.archive.bind(f.sessions);
    let fail = true;
    f.sessions.archive = async (id: string) => {
      if (fail) { fail = false; throw new KanbanError('ARCHIVE_FAILED', 'Native archive failed.'); }
      return archive(id);
    };
    return { restore: () => { f.sessions.archive = archive; } };
  }

  it('retries a retained external checkout after a transient archive failure', async () => {
    const f = await setup();
    const { task, sessionId, root, setCalls } = await attachedTask(f, 'External retry');
    const archive = transientArchiveFailure(f);
    await f.app.command({ type: 'task.delete', taskId: task.id, confirmed: true, expectedWorktreePath: root, discardChanges: false });
    await f.app.worktrees.settle();
    const failed = f.store.requireTask(task.id);
    // The pass settled the checkout (retained externally) and cleared the binding
    // before the archive failed; that is the checkpoint the retry resumes.
    expect(failed.worktree).toBeNull();
    expect(failed.operation).toMatchObject({ phase: 'failed', gitCompleted: true, retainedCheckoutPath: root, retainedCheckoutReason: 'external' });
    expect(failed.operation?.error?.code).toBe('ARCHIVE_FAILED');
    expect(f.git.removed).toEqual([]);
    expect(f.sessions.archived).toEqual([]);
    archive.restore();
    await f.app.command({ type: 'operation.retry', taskId: task.id });
    await f.app.worktrees.settle();
    expect(f.store.snapshot().tasks.some(value => value.id === task.id)).toBe(false);
    expect(f.git.removed).toEqual([]);
    expect(f.git.trees.has(root)).toBe(true);
    expect(await readFile(path.join(root, 'apps', 'web', 'app.txt'), 'utf8')).toBe('keep me\n');
    expect(f.sessions.archived).toEqual([sessionId]);
    expect(setCalls).toEqual([]);
    expect((await f.app.snapshot()).retainedCheckouts).toEqual([expect.objectContaining({ path: root, reason: 'external' })]);
  });

  it('retries an already-removed owned checkout without a second Git removal', async () => {
    const f = await setup();
    const task = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Owned retry', description: '' });
    const sessionId = f.store.requireTask(task.id).sessionIds[0]!;
    const root = path.join(f.root, 'trees', 'owned-retry');
    await f.app.command({ type: 'worktree.create', taskId: task.id, mode: 'new', path: root, branchName: 'task/owned-retry', sourceBranch: 'main' });
    const archive = transientArchiveFailure(f);
    await f.app.command({ type: 'task.delete', taskId: task.id, confirmed: true, expectedWorktreePath: root });
    await f.app.worktrees.settle();
    const failed = f.store.requireTask(task.id);
    expect(failed.worktree).toBeNull();
    expect(failed.operation).toMatchObject({ phase: 'failed', gitCompleted: true });
    expect(failed.operation?.retainedCheckoutPath).toBeUndefined();
    expect(failed.operation?.error?.code).toBe('ARCHIVE_FAILED');
    expect(f.git.removed).toEqual([root]);
    expect(f.sessions.archived).toEqual([]);
    archive.restore();
    await f.app.command({ type: 'operation.retry', taskId: task.id });
    await f.app.worktrees.settle();
    expect(f.store.snapshot().tasks.some(value => value.id === task.id)).toBe(false);
    // The retry archived the remaining conversation and never removed Git again.
    expect(f.git.removed).toEqual([root]);
    expect(f.sessions.archived).toEqual([sessionId]);
    expect(f.sessions.dirs.get(sessionId)).toBe(f.project.projectPath);
  });

  it('resumes a retained external deletion from the checkpoint a restart left behind', async () => {
    const f = await setup();
    const { task, sessionId, root, setCalls } = await attachedTask(f, 'External restart');
    const gate = deferred();
    const archive = f.sessions.archive.bind(f.sessions);
    f.sessions.archive = async (id: string) => { await gate.promise; return archive(id); };
    await f.app.command({ type: 'task.delete', taskId: task.id, confirmed: true, expectedWorktreePath: root });
    await expect.poll(() => f.store.requireTask(task.id).operation?.phase, { timeout: 5000 }).toBe('archiving');
    const closing = f.app.close();
    gate.resolve();
    await closing;
    // The real command produced this checkpoint: the checkout step settled while the
    // archive was still pending, so the restart resumes the remainder.
    const checkpoint = f.store.requireTask(task.id);
    expect(checkpoint.worktree).toBeNull();
    expect(checkpoint.operation).toMatchObject({ phase: 'queued', gitCompleted: true, retainedCheckoutPath: root });
    f.sessions.archive = archive;
    const reopened = new KanbanApp(await HubRepository.open(f.storage), f.sessions, f.git, { probe: f.probe }, f.workspaces);
    await reopened.initialize();
    await reopened.worktrees.settle();
    expect(reopened.store.snapshot().tasks.some(value => value.id === task.id)).toBe(false);
    expect(f.git.removed).toEqual([]);
    expect(f.git.trees.has(root)).toBe(true);
    expect(await readFile(path.join(root, 'apps', 'web', 'app.txt'), 'utf8')).toBe('keep me\n');
    expect(f.sessions.archived).toEqual([sessionId]);
    expect(setCalls).toEqual([]);
    expect((await reopened.snapshot()).retainedCheckouts).toEqual([expect.objectContaining({ path: root, reason: 'external' })]);
    await reopened.close();
  });

  it('refuses a retry when another checkout was bound after the checkout settled', async () => {
    const f = await setup();
    const { task, root } = await attachedTask(f, 'External rebound');
    const archive = transientArchiveFailure(f);
    await f.app.command({ type: 'task.delete', taskId: task.id, confirmed: true, expectedWorktreePath: root });
    await f.app.worktrees.settle();
    expect(f.store.requireTask(task.id).operation?.gitCompleted).toBe(true);
    archive.restore();
    const replacement = path.join(f.root, 'trees', 'replacement');
    await mkdir(path.join(replacement, 'apps', 'web'), { recursive: true });
    await f.store.transact(draft => {
      draft.tasks.find(value => value.id === task.id)!.worktree = { path: replacement, branch: 'task/replacement', owned: true, status: 'ready' };
    });
    await expect(f.app.command({ type: 'operation.retry', taskId: task.id })).rejects.toMatchObject({ code: 'WORKTREE_CHANGED' });
    expect(f.git.removed).toEqual([]);
    expect(f.sessions.archived).toEqual([]);
    expect(f.store.requireTask(task.id).worktree?.path).toBe(replacement);
  });
});
