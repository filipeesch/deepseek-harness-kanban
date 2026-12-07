import { describe, expect, it } from 'vitest';
import { CheckoutPreflight, type DestructiveRequest } from '../../src/host/checkout-preflight.js';
import { KanbanError } from '../../src/shared/errors.js';
import type { GitRepository } from '../../src/shared/ports.js';
import type { Project, Task } from '../../src/shared/types.js';

const project: Project = { id: 'project', projectKey: 'project', name: 'Web', projectPath: '/repo/apps/web', gitRootPath: '/repo' };
const repository = { project, root: '/repo', projectPath: '/repo/apps/web', commonDirectory: '/repo/.git' } as unknown as GitRepository;

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task', projectId: 'project', title: 'Task', description: '', columnId: 'backlog', position: 0,
    sessionIds: ['session'], closedSessionIds: [], effectiveCwd: '/repo/apps/web', worktree: null, operation: null,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...overrides,
  };
}

const owned = { path: '/trees/task', branch: 'task', owned: true, status: 'ready' as const };
const attached = { path: '/trees/task', branch: 'task', owned: false, status: 'ready' as const };

interface Options { dirty?: boolean; shared?: boolean; unavailable?: boolean }

/** A preflight whose every outside call is counted, so an absent call is provable. */
function fixture(options: Options = {}) {
  const calls = { sharing: 0, activeOperations: 0, projectDirectory: 0, assertRemovable: 0, localChanges: 0 };
  const sharing = { async assertExclusive() { calls.sharing += 1; if (options.shared === true) throw new KanbanError('SHARED_WORKTREE', 'Another DSH conversation is using this checkout.', {}); } };
  const index = { async activeOperations() { calls.activeOperations += 1; return []; } };
  const git = {
    async projectDirectory() { calls.projectDirectory += 1; if (options.unavailable === true) throw new KanbanError('PATH_UNAVAILABLE', 'The directory is gone.', {}); return '/repo/apps/web'; },
    async assertRemovable() { calls.assertRemovable += 1; },
    async localChanges() { calls.localChanges += 1; return options.dirty === true; },
  };
  const preflight = new CheckoutPreflight({ git, sharing, index } as never);
  const plan = (request: DestructiveRequest, target: Task, withRepository = true) => preflight.plan({ task: target, project, request, ...(withRepository ? { repository } : {}) });
  return { calls, plan };
}

describe('CheckoutPreflight', () => {
  it('decides a clean owned deletion without consulting sharing', async () => {
    const f = fixture();
    const plan = await f.plan({ kind: 'delete', discardChanges: false }, task({ worktree: owned }));
    expect(plan).toMatchObject({ checkout: 'remove', removalTarget: '/trees/task', verifiedClean: true });
    expect(f.calls.sharing).toBe(0);
    expect(f.calls.activeOperations).toBe(0);
    expect(f.calls.projectDirectory).toBe(1);
    expect(f.calls.assertRemovable).toBe(1);
    expect(f.calls.localChanges).toBe(1);
  });

  it('still refuses a dirty owned deletion without discard consent', async () => {
    const f = fixture({ dirty: true });
    await expect(f.plan({ kind: 'delete', discardChanges: false }, task({ worktree: owned }))).rejects.toMatchObject({ code: 'DISCARD_REQUIRED' });
    expect(f.calls.sharing).toBe(0);
    expect(f.calls.localChanges).toBe(1);
  });

  it('keeps the sharing refusal for worktree-only removal', async () => {
    const f = fixture({ shared: true });
    await expect(f.plan({ kind: 'remove', discardChanges: false }, task({ worktree: owned }))).rejects.toMatchObject({ code: 'SHARED_WORKTREE' });
    expect(f.calls.sharing).toBe(1);
    expect(f.calls.assertRemovable).toBe(0);
  });

  it('checks the foreign-operation refusal only for a forced worktree-only removal', async () => {
    const f = fixture();
    await f.plan({ kind: 'remove', discardChanges: false, force: true }, task({ worktree: owned }));
    expect(f.calls.activeOperations).toBe(1);
    expect(f.calls.sharing).toBe(1);
    const deletion = fixture();
    await deletion.plan({ kind: 'delete', discardChanges: false, force: true }, task({ worktree: owned }));
    expect(deletion.calls.activeOperations).toBe(0);
    expect(deletion.calls.sharing).toBe(0);
  });

  it('retains an attached checkout without probing the repository or sharing', async () => {
    const f = fixture({ shared: true });
    const plan = await f.plan({ kind: 'delete', discardChanges: false }, task({ worktree: attached }), false);
    expect(plan).toEqual({ checkout: 'retain', retainedPath: '/trees/task', retainReason: 'external' });
    expect(f.calls).toEqual({ sharing: 0, activeOperations: 0, projectDirectory: 0, assertRemovable: 0, localChanges: 0 });
  });

  it('retains an owned checkout whose base directory is unavailable', async () => {
    const f = fixture({ unavailable: true });
    const plan = await f.plan({ kind: 'delete', discardChanges: false }, task({ worktree: owned }), false);
    expect(plan).toEqual({ checkout: 'retain', retainedPath: '/trees/task', retainReason: 'unresolved' });
    expect(f.calls.sharing).toBe(0);
    expect(f.calls.assertRemovable).toBe(0);
  });
});
