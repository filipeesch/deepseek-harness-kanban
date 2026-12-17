import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TaskAttachmentStore } from '../../src/host/task-attachments/store.js';

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'kanban-attachment-stream-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function drain(stream: Readable): Promise<Buffer> { const parts: Buffer[] = []; for await (const chunk of stream) parts.push(Buffer.from(chunk)); return Buffer.concat(parts); }

describe('task attachment streaming', () => {
  it('stores a stream under the given identity and reads the same bytes back as a stream', async () => {
    const store = new TaskAttachmentStore(root);
    const record = { id: 'att-9', name: 'big.bin', bytes: 6 };
    await store.storeStream('task-1', record, Readable.from([Buffer.from([1, 2, 3]), Buffer.from([4, 5, 6])]));
    expect([...await drain(await store.openRead('task-1', record))]).toEqual([1, 2, 3, 4, 5, 6]);
    expect([...await store.read('task-1', record)]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('carries an empty file', async () => {
    const store = new TaskAttachmentStore(root);
    const record = { id: 'att-0', name: 'empty.txt', bytes: 0 };
    await store.storeStream('task-1', record, Readable.from([]));
    expect((await drain(await store.openRead('task-1', record))).length).toBe(0);
  });

  it('never replaces an existing object and leaves it intact', async () => {
    const store = new TaskAttachmentStore(root);
    const record = { id: 'att-1', name: 'a.txt', bytes: 2 };
    await store.storeStream('task-1', record, Readable.from([Buffer.from([7, 7])]));
    await expect(store.storeStream('task-1', record, Readable.from([Buffer.from([9, 9])]))).rejects.toThrow();
    expect([...await store.read('task-1', record)]).toEqual([7, 7]);
  });

  it('removes a partial object when the stream fails or has the wrong length', async () => {
    const store = new TaskAttachmentStore(root);
    const failing = Readable.from((async function* () { yield Buffer.from([1]); throw new Error('network lost'); })());
    await expect(store.storeStream('task-1', { id: 'att-2', name: 'x.bin', bytes: 2 }, failing)).rejects.toThrow('network lost');
    await expect(store.storeStream('task-1', { id: 'att-3', name: 'y.bin', bytes: 5 }, Readable.from([Buffer.from([1, 2])]))).rejects.toMatchObject({ code: 'ATTACHMENT_CORRUPT' });
    expect(await store.list('task-1')).toEqual([]);
  });

  it('refuses to open a missing object or one whose length no longer matches', async () => {
    const store = new TaskAttachmentStore(root);
    await expect(store.openRead('task-1', { id: 'att-4', name: 'gone.txt', bytes: 1 })).rejects.toMatchObject({ code: 'ATTACHMENT_MISSING' });
    const stored = await store.store('task-1', { name: 'z.txt', origin: 'upload', data: new Uint8Array([1, 2, 3]) }, 'att-5');
    await expect(store.openRead('task-1', { ...stored.attachment, bytes: 9 })).rejects.toMatchObject({ code: 'ATTACHMENT_CORRUPT' });
  });

  it('keeps one task from addressing another task through a hostile identity', async () => {
    const store = new TaskAttachmentStore(root);
    await expect(store.storeStream('../escape', { id: 'att-6', name: 'a.txt', bytes: 1 }, Readable.from([Buffer.from([1])]))).rejects.toMatchObject({ code: 'INVALID_ID' });
  });
});
