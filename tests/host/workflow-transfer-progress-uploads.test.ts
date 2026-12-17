import { mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TransferProgressRegistry } from '../../src/host/workflow-transfer/progress.js';
import { TransferUploads, UPLOAD_FREE_MARGIN_BYTES, UPLOAD_MAX_AGE_MS, UPLOAD_SPACE_CHECK_BYTES } from '../../src/host/workflow-transfer/uploads.js';

describe('transfer progress', () => {
  it('never lets a counter fall and grows the total with what it discovers', () => {
    const registry = new TransferProgressRegistry();
    registry.begin('a', 'preparing', 3);
    registry.advance('a', { phase: 'writing', done: 2 });
    registry.advance('a', { done: 1 });
    expect(registry.read('a')).toEqual({ phase: 'writing', done: 2, total: 3 });
    registry.advance('a', { done: 5 });
    expect(registry.read('a')).toEqual({ phase: 'writing', done: 5, total: 5 });
    registry.finish('a');
    expect(registry.read('a')).toEqual({ phase: 'finished', done: 5, total: 5 });
  });

  it('reports a failure with its message and an unknown id as null', () => {
    const registry = new TransferProgressRegistry();
    registry.begin('a', 'writing', 4);
    registry.advance('a', { done: 1 });
    registry.fail('a', 'task changed');
    expect(registry.read('a')).toEqual({ phase: 'failed', done: 1, total: 4, message: 'task changed' });
    expect(registry.read('missing')).toBeNull();
  });

  it('drops a record after its retention and bounds how many it keeps', () => {
    let clock = 0;
    const registry = new TransferProgressRegistry(() => clock);
    registry.begin('old', 'writing', 1);
    clock += 2 * 60 * 60 * 1000;
    expect(registry.read('old')).toBeNull();
    for (let index = 0; index < 100; index += 1) registry.begin('id-' + String(index), 'writing', 1);
    expect(registry.read('id-0')).toBeNull();
    expect(registry.read('id-99')).not.toBeNull();
  });
});

describe('transfer uploads', () => {
  let root: string;
  beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), 'transfer-uploads-')); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it('stores a body, finds it by its opaque identifier, and discards it', async () => {
    const uploads = new TransferUploads(path.join(root, 'u'));
    const stored = await uploads.store(Readable.from([Buffer.from('hello '), Buffer.from('world')]), 11);
    expect(stored.bytes).toBe(11);
    const file = await uploads.require(stored.uploadId);
    expect((await stat(file)).size).toBe(11);
    await uploads.discard(stored.uploadId);
    await expect(uploads.require(stored.uploadId)).rejects.toMatchObject({ code: 'TRANSFER_UPLOAD_MISSING' });
  });

  it('refuses an identifier that is not one the host generated, with no path in the message', async () => {
    const uploads = new TransferUploads(path.join(root, 'u'));
    for (const hostile of ['../../etc/passwd', 'abc', '', '00000000-0000-0000-0000-000000000000/../x']) {
      const failure = await uploads.require(hostile).catch((error: unknown) => error as Error);
      expect(failure).toMatchObject({ code: 'TRANSFER_UPLOAD_MISSING' });
      expect((failure as Error).message).not.toContain(root);
    }
    expect(uploads.pathOf('../x')).toBeUndefined();
  });

  it('removes the partial file of a failed upload and refuses an empty one', async () => {
    const uploads = new TransferUploads(path.join(root, 'u'));
    const failing = Readable.from((async function* () { yield Buffer.from('part'); throw new Error('connection reset'); })());
    await expect(uploads.store(failing, undefined)).rejects.toThrow('connection reset');
    await expect(uploads.store(Readable.from([]), 0)).rejects.toMatchObject({ code: 'TRANSFER_INVALID_DOCUMENT' });
    expect(await readdir(path.join(root, 'u'))).toEqual([]);
  });

  it('refuses a declared size that cannot fit the free space', async () => {
    const uploads = new TransferUploads(path.join(root, 'u'));
    await expect(uploads.store(Readable.from([Buffer.from('x')]), Number.MAX_SAFE_INTEGER)).rejects.toMatchObject({ code: 'TRANSFER_NO_SPACE' });
    expect(await readdir(path.join(root, 'u'))).toEqual([]);
  });

  it('stops a chunked upload with no declared length when the disk runs low, and removes the partial file', async () => {
    const uploads = new TransferUploads(path.join(root, 'u'));
    let free: number | undefined = UPLOAD_FREE_MARGIN_BYTES * 4;
    uploads.freeBytes = async () => free;
    const chunk = Buffer.alloc(8 * 1024 * 1024, 7);
    let sent = 0;
    const body = Readable.from((async function* () { for (;;) { sent += chunk.length; if (sent > UPLOAD_SPACE_CHECK_BYTES) free = 1024; yield chunk; if (sent > UPLOAD_SPACE_CHECK_BYTES * 8) throw new Error('the upload was never stopped'); } })());
    await expect(uploads.store(body, undefined)).rejects.toMatchObject({ code: 'TRANSFER_NO_SPACE' });
    expect(sent).toBeLessThan(UPLOAD_SPACE_CHECK_BYTES * 3);
    expect(await readdir(path.join(root, 'u'))).toEqual([]);
  });

  it('lets a chunked upload through while there is room, and when the platform cannot report the space', async () => {
    const uploads = new TransferUploads(path.join(root, 'u'));
    const chunk = Buffer.alloc(4 * 1024 * 1024, 1);
    const body = (): Readable => Readable.from((async function* () { for (let i = 0; i < 20; i += 1) yield chunk; })());
    uploads.freeBytes = async () => UPLOAD_FREE_MARGIN_BYTES * 10;
    expect((await uploads.store(body(), undefined)).bytes).toBe(20 * chunk.length);
    uploads.freeBytes = async () => undefined;
    expect((await uploads.store(body(), undefined)).bytes).toBe(20 * chunk.length);
  });

  it('sweeps only stale uploads and leaves unrelated files alone', async () => {
    const dir = path.join(root, 'u');
    let clock = Date.now();
    const uploads = new TransferUploads(dir, () => clock);
    const fresh = await uploads.store(Readable.from([Buffer.from('a')]), 1);
    const stale = await uploads.store(Readable.from([Buffer.from('b')]), 1);
    const old = new Date(clock - UPLOAD_MAX_AGE_MS - 60_000);
    await utimes(path.join(dir, stale.uploadId + '.zip'), old, old);
    await writeFile(path.join(dir, 'notes.txt'), 'keep');
    expect(await uploads.sweep()).toBe(1);
    clock += 1000;
    await expect(uploads.require(fresh.uploadId)).resolves.toBeDefined();
    await expect(uploads.require(stale.uploadId)).rejects.toThrow();
    expect((await readdir(dir)).sort()).toEqual([fresh.uploadId + '.zip', 'notes.txt'].sort());
    expect(await new TransferUploads(path.join(root, 'none')).sweep()).toBe(0);
  });
});
