import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, rm, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { KanbanError } from '../../shared/errors.js';

/**
 * Temporary storage for an uploaded archive.
 *
 * Reading the plan, mapping projects, and applying are separate requests, so the
 * archive is held as a file between them instead of in memory. The directory
 * belongs to the plugin, a file's name is an opaque identifier the host generated,
 * and nothing here ever returns a path to the browser.
 */

const UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A stale upload is removed by the startup sweep after this long. */
export const UPLOAD_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Free space that must remain after an upload, so a transfer never fills the disk. */
export const UPLOAD_FREE_MARGIN_BYTES = 256 * 1024 * 1024;
/** How many received bytes pass between two reads of the free space of a chunked upload. */
export const UPLOAD_SPACE_CHECK_BYTES = 64 * 1024 * 1024;

export class TransferUploads {
  constructor(private readonly root: string, private readonly now: () => number = Date.now) {
    if (!path.isAbsolute(root)) throw new KanbanError('TRANSFER_UNAVAILABLE', 'The upload directory must be an absolute path.');
  }

  /** The absolute path of one upload, for the host's own reader; undefined for a malformed identifier. */
  pathOf(uploadId: string): string | undefined {
    return UPLOAD_ID.test(uploadId) ? path.join(this.root, uploadId + '.zip') : undefined;
  }

  /** The path of one upload that exists; any other identifier is refused with the same message. */
  async require(uploadId: string): Promise<string> {
    const file = this.pathOf(uploadId);
    if (file !== undefined) {
      try { if ((await stat(file)).isFile()) return file; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    throw new KanbanError('TRANSFER_UPLOAD_MISSING', 'The uploaded archive is no longer available. Choose the file again.');
  }

  /**
   * Store one request body. The declared length, when the browser sent it, must fit the
   * free space; the bytes are written with backpressure; a failed or aborted upload
   * removes its partial file.
   */
  async store(body: Readable, declaredBytes: number | undefined): Promise<{ uploadId: string; bytes: number }> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    if (declaredBytes !== undefined) {
      const free = await this.freeBytes();
      if (free !== undefined && declaredBytes + UPLOAD_FREE_MARGIN_BYTES > free) {
        throw new KanbanError('TRANSFER_NO_SPACE', 'The archive is ' + String(declaredBytes) + ' bytes but only ' + String(free) + ' bytes are free for it; free some disk space and try again.', { declared: declaredBytes, free });
      }
    }
    const uploadId = randomUUID();
    const file = path.join(this.root, uploadId + '.zip');
    const handle = await open(file, 'wx', 0o600);
    try {
      // A chunked upload states no length, so the space is watched as the bytes arrive: the disk is read
      // once per checkpoint, not per chunk, and the upload stops with the same refusal a declared one gets.
      let received = 0;
      let nextCheck = UPLOAD_SPACE_CHECK_BYTES;
      const watcher = new Transform({
        transform: (chunk: Buffer, _encoding, done) => {
          received += chunk.length;
          if (received < nextCheck) { done(null, chunk); return; }
          nextCheck = received + UPLOAD_SPACE_CHECK_BYTES;
          void this.freeBytes().then(free => {
            if (free !== undefined && free < UPLOAD_FREE_MARGIN_BYTES) done(new KanbanError('TRANSFER_NO_SPACE', 'The disk is nearly full after ' + String(received) + ' bytes of the archive; free some disk space and try again.', { received, free }));
            else done(null, chunk);
          }, error => done(error as Error));
        },
      });
      await pipeline(body, watcher, handle.createWriteStream({ autoClose: true }));
      const bytes = (await stat(file)).size;
      if (bytes === 0) throw new KanbanError('TRANSFER_INVALID_DOCUMENT', 'The uploaded file is empty.');
      return { uploadId, bytes };
    } catch (error) {
      await rm(file, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async discard(uploadId: string): Promise<void> {
    const file = this.pathOf(uploadId);
    if (file !== undefined) await rm(file, { force: true });
  }

  /** Remove uploads older than the retention time; returns how many were removed. */
  async sweep(): Promise<number> {
    let names: string[];
    try { names = await readdir(this.root); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0; throw error; }
    let removed = 0;
    for (const name of names) {
      if (!name.endsWith('.zip') || !UPLOAD_ID.test(name.slice(0, -4))) continue;
      const file = path.join(this.root, name);
      try {
        const info = await stat(file);
        if (this.now() - info.mtimeMs > UPLOAD_MAX_AGE_MS) { await rm(file, { force: true }); removed += 1; }
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    return removed;
  }

  /** The bytes free for the plugin's private directory; undefined when the platform cannot say. */
  async freeBytes(): Promise<number | undefined> {
    try { const info = await statfs(this.root); return info.bavail * info.bsize; }
    catch { return undefined; }
  }
}
