import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoardAdministration, type BoardRevisionPort } from '../../src/host/board-administration.js';
import { HubRepository } from '../../src/host/hub-repository.js';
import { TaskAttachmentStore } from '../../src/host/task-attachments/store.js';
import { createTransferService, gitCommandWrites, projectGitRunner } from '../../src/host/workflow-transfer/compose.js';
import type { GitExecutor } from '../../src/shared/ports.js';
import type { GitProject } from '../../src/shared/types.js';
import { MemoryHubStorage } from './helpers.js';

class Revisions implements BoardRevisionPort { async record(): Promise<void> {} }
let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), 'transfer-compose-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('git runner', () => {
  it('asks for write access only for the commands that change the repository or write a file', () => {
    for (const args of [['fetch', 'x'], ['branch', 'b', 'c'], ['worktree', 'add'], ['bundle', 'create', 'f', 'ref'], ['update-ref', 'refs/heads/b', 'a'.repeat(40), '']]) expect(gitCommandWrites(args)).toBe(true);
    for (const args of [['rev-parse', 'x'], ['merge-base', 'a', 'b'], ['bundle', 'verify', 'f'], ['rev-list', '--count', 'x'], ['status', '--porcelain']]) expect(gitCommandWrites(args)).toBe(false);
  });

  it('runs every command through the confined executor with the matching access and deadline', async () => {
    const run = vi.fn(async () => ({ exitCode: 0, stdout: '', stderr: '' }));
    const executor = { run, assertPolicy: async () => {} } as unknown as GitExecutor;
    const project = { id: 'p', name: 'P', projectPath: '/r', gitRootPath: '/r' } as unknown as GitProject;
    const runner = projectGitRunner(executor, project, ['s1']);
    await runner(['rev-parse', 'HEAD']);
    await runner(['bundle', 'create', '/tmp/x', 'refs/heads/f']);
    expect(run).toHaveBeenNthCalledWith(1, project, ['rev-parse', 'HEAD'], ['s1'], undefined, 'read', 'read');
    expect(run).toHaveBeenNthCalledWith(2, project, ['bundle', 'create', '/tmp/x', 'refs/heads/f'], ['s1'], undefined, 'write', 'tree');
  });
});

describe('transfer service', () => {
  it('exposes the whole service surface, reports progress, and discards what it stored', async () => {
    const hubs = await HubRepository.open(new MemoryHubStorage(), { id: () => 'id-1', now: () => '2026-11-20T10:00:00.000Z' });
    const service = createTransferService({
      hubs, boards: new BoardAdministration({ hubs, revisions: new Revisions() }),
      persistence: { open: async () => { throw new Error('unused'); }, stat: async () => undefined, exists: async () => false, create: async () => { throw new Error('unused'); } },
      lineageOf: async () => [], sessions: { isIdle: async () => true }, executor: { run: async () => ({ exitCode: 0, stdout: '', stderr: '' }), assertPolicy: async () => {} },
      taskAttachments: new TaskAttachmentStore(path.join(root, 'a')), answerAttachments: new TaskAttachmentStore(path.join(root, 'b')),
      questions: { storage: { load: () => undefined, save: async () => {}, remove: async () => true, ids: () => [] }, drafts: { load: () => undefined, save: async () => {}, remove: async () => true, records: () => [] }, revisions: { load: () => undefined, save: async () => {}, remove: async () => true } },
      revisionStore: { load: async () => undefined, save: async () => {} },
      registerProject: async () => { throw new Error('unused'); }, createWorktree: async () => { throw new Error('unused'); }, setDirectory: async () => {}, attachSessions: async () => {},
      isDirty: async () => false, privateDirectory: root,
    });
    expect(service.progress('nope')).toBeNull();
    const stored = await service.storeUpload(Readable.from([Buffer.from('not a zip')]), 9);
    expect(stored.bytes).toBe(9);
    await expect(service.read({ hubId: hubs.defaultHubId(), uploadId: stored.uploadId })).rejects.toMatchObject({ code: 'TRANSFER_NOT_ZIP' });
    await service.discard(stored.uploadId);
    await expect(service.read({ hubId: hubs.defaultHubId(), uploadId: stored.uploadId })).rejects.toMatchObject({ code: 'TRANSFER_UPLOAD_MISSING' });
    await hubs.close();
  });
});
