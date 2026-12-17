import { open as openFile, type FileHandle } from 'node:fs/promises';
import { Readable, Transform, pipeline } from 'node:stream';
import { createDeflateRaw, createInflateRaw, crc32 } from 'node:zlib';
import { ARCHIVE_MAX_ENTRIES, ARCHIVE_MAX_ENTRY_BYTES, assertSafeEntryName, isPreviousGzipExport } from '../../domain/workflow-transfer/archive-format.js';
import { KanbanError } from '../../shared/errors.js';

/**
 * A small ZIP64 writer and reader over node:zlib and node:fs/promises.
 *
 * The writer produces the archive as a Node Readable and moves one bounded
 * chunk at a time, honoring backpressure, so memory never depends on the size
 * of an entry. The reader seeks: it reads the end records, validates every
 * central entry and its local header, and streams one entry at a time through
 * an inflation guard. Only stored (0) and deflate (8) entries are supported.
 *
 * Nothing here knows what the entries mean; the archive layout lives in
 * archive-format.ts and this module only enforces its safe-name rule.
 */

const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const DESCRIPTOR_SIGNATURE = 0x08074b50;
const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;

const FLAG_ENCRYPTED = 0x0001;
const FLAG_DESCRIPTOR = 0x0008;
const FLAG_UTF8 = 0x0800;
/** Strong encryption (bit 6) and masked local header data (bit 13) both mean the entry is not plainly readable. */
const FLAG_STRONG_ENCRYPTION = 0x0040;
const FLAG_MASKED_HEADER = 0x2000;

const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;

const VERSION_NEEDED = 45;
/** Unix host in the high byte, so a regular extraction restores readable files. */
const VERSION_MADE_BY = (3 << 8) | 45;
/** 1980-01-01 00:00:00, the earliest DOS timestamp: equal input must produce equal bytes. */
const DOS_TIME = 0x0000;
const DOS_DATE = 0x0021;
const FILE_ATTRIBUTES = (0o100644 << 16) >>> 0;
const DIRECTORY_ATTRIBUTES = ((0o040755 << 16) | 0x10) >>> 0;

const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;
const WRITE_SLICE_BYTES = 256 * 1024;
const READ_BLOCK_BYTES = 256 * 1024;
/** Deflated input is fed in small slices so one slice cannot expand into a large burst of output. */
const INFLATE_SLICE_BYTES = 16 * 1024;
const CENTRAL_WINDOW_BYTES = 1024 * 1024;
const OUTPUT_BATCH_BYTES = 64 * 1024;

export type ZipMethod = 'deflate' | 'store';

export interface ZipEntryOptions {
  /** Deflate for text, store for payloads that are already compressed. Defaults to deflate. */
  method?: ZipMethod;
}

export interface ZipWriterOptions {
  /** How many bytes the output may buffer before an add call waits for the consumer. */
  highWaterMark?: number;
}

function invalid(message: string, details?: Record<string, unknown>): KanbanError {
  return new KanbanError('TRANSFER_INVALID_DOCUMENT', message, details);
}

function aborted(): KanbanError {
  return new KanbanError('TRANSFER_ABORTED', 'The archive was aborted before it was complete.');
}

function writeUInt64(buffer: Buffer, value: number, offset: number): void {
  buffer.writeBigUInt64LE(BigInt(value), offset);
}

/** The central directory record of one entry, kept compact until finalize. */
function centralRecord(name: Buffer, flags: number, method: number, crc: number, compressedSize: number, size: number, offset: number): Buffer {
  const directory = name[name.length - 1] === 0x2f;
  const needSize = size >= MAX_UINT32;
  const needCompressed = compressedSize >= MAX_UINT32;
  const needOffset = offset >= MAX_UINT32;
  const extraLength = (needSize || needCompressed || needOffset) ? 4 + (needSize ? 8 : 0) + (needCompressed ? 8 : 0) + (needOffset ? 8 : 0) : 0;
  const record = Buffer.alloc(46 + name.length + extraLength);
  record.writeUInt32LE(CENTRAL_SIGNATURE, 0);
  record.writeUInt16LE(VERSION_MADE_BY, 4);
  record.writeUInt16LE(VERSION_NEEDED, 6);
  record.writeUInt16LE(flags, 8);
  record.writeUInt16LE(method, 10);
  record.writeUInt16LE(DOS_TIME, 12);
  record.writeUInt16LE(DOS_DATE, 14);
  record.writeUInt32LE(crc, 16);
  record.writeUInt32LE(needCompressed ? MAX_UINT32 : compressedSize, 20);
  record.writeUInt32LE(needSize ? MAX_UINT32 : size, 24);
  record.writeUInt16LE(name.length, 28);
  record.writeUInt16LE(extraLength, 30);
  // Offsets 32 (comment length), 34 (disk number) and 36 (internal attributes) stay zero.
  record.writeUInt32LE(directory ? DIRECTORY_ATTRIBUTES : FILE_ATTRIBUTES, 38);
  record.writeUInt32LE(needOffset ? MAX_UINT32 : offset, 42);
  name.copy(record, 46);
  if (extraLength > 0) {
    let cursor = 46 + name.length;
    record.writeUInt16LE(0x0001, cursor);
    record.writeUInt16LE(extraLength - 4, cursor + 2);
    cursor += 4;
    if (needSize) { writeUInt64(record, size, cursor); cursor += 8; }
    if (needCompressed) { writeUInt64(record, compressedSize, cursor); cursor += 8; }
    if (needOffset) writeUInt64(record, offset, cursor);
  }
  return record;
}

/**
 * A streaming ZIP64 archive writer.
 *
 * Entries are written strictly in call order with a fixed timestamp and fixed
 * attributes, each behind a ZIP64 data descriptor, so equal input produces
 * equal bytes. The central directory and the end records are written only by
 * finalize(): an archive that is aborted or fails before that point has no
 * central directory and no reader accepts it.
 *
 * Every add call resolves when its entry has been handed to the output with
 * backpressure honored, so a producer that awaits each call holds at most one
 * chunk. The output must be consumed (piped to a response or a file) for the
 * calls to make progress beyond the output's high-water mark.
 */
export class ZipArchiveWriter {
  /** The archive bytes. Destroying it before finalize() aborts the archive. */
  readonly readable: Readable;
  private readonly names = new Set<string>();
  private readonly central: Buffer[] = [];
  private chain: Promise<void> = Promise.resolve();
  private waiter: { resolve: () => void; reject: (error: Error) => void } | null = null;
  private offset = 0;
  private finalized = false;

  constructor(options: ZipWriterOptions = {}) {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the Readable callbacks need the writer, not the stream.
    const self = this;
    this.readable = new Readable({
      highWaterMark: options.highWaterMark ?? 64 * 1024,
      read() {
        const waiter = self.waiter;
        self.waiter = null;
        waiter?.resolve();
      },
      destroy(error, callback) {
        const waiter = self.waiter;
        self.waiter = null;
        waiter?.reject(error ?? aborted());
        callback(error);
      },
    });
    // A failure reaches the producer through its awaited calls and the consumer through its pipeline; this keeps a detached output from crashing the host.
    this.readable.on('error', () => undefined);
  }

  /** How many entries have been written so far. */
  get entryCount(): number { return this.central.length; }

  /** How many archive bytes have been produced so far. */
  get bytesWritten(): number { return this.offset; }

  /** Add one entry whose bytes are already in memory. */
  addBuffer(name: string, data: Uint8Array | string, options: ZipEntryOptions = {}): Promise<void> {
    const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    return this.addStream(name, [bytes], options);
  }

  /** Add one entry from a source of binary chunks, never holding more than one chunk. */
  addStream(name: string, source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, options: ZipEntryOptions = {}): Promise<void> {
    let encodedName: Buffer;
    try {
      this.assertOpen();
      assertSafeEntryName(name);
      if (this.names.has(name)) throw new KanbanError('TRANSFER_INVALID_DOCUMENT', 'The archive entry "' + name + '" is added twice.', { entry: name });
      encodedName = Buffer.from(name, 'utf8');
    } catch (error) {
      return Promise.reject(error);
    }
    this.names.add(name);
    const method = options.method === 'store' ? METHOD_STORE : METHOD_DEFLATE;
    return this.enqueue(() => this.writeEntry(encodedName, method, source));
  }

  /** Write the central directory and the end records and close the output. */
  finalize(): Promise<void> {
    try { this.assertOpen(); } catch (error) { return Promise.reject(error); }
    this.finalized = true;
    return this.enqueue(async () => {
      const directoryOffset = this.offset;
      let batch: Buffer[] = [];
      let batched = 0;
      let directorySize = 0;
      for (const record of this.central) {
        batch.push(record); batched += record.length; directorySize += record.length;
        if (batched >= OUTPUT_BATCH_BYTES) { await this.emit(Buffer.concat(batch)); batch = []; batched = 0; }
      }
      if (batch.length > 0) await this.emit(Buffer.concat(batch));
      const count = this.central.length;

      const zip64Record = Buffer.alloc(56);
      zip64Record.writeUInt32LE(ZIP64_EOCD_SIGNATURE, 0);
      writeUInt64(zip64Record, 44, 4);
      zip64Record.writeUInt16LE(VERSION_MADE_BY, 12);
      zip64Record.writeUInt16LE(VERSION_NEEDED, 14);
      // Offsets 16 (this disk) and 20 (directory disk) stay zero.
      writeUInt64(zip64Record, count, 24);
      writeUInt64(zip64Record, count, 32);
      writeUInt64(zip64Record, directorySize, 40);
      writeUInt64(zip64Record, directoryOffset, 48);
      const zip64Offset = this.offset;

      const locator = Buffer.alloc(20);
      locator.writeUInt32LE(ZIP64_LOCATOR_SIGNATURE, 0);
      writeUInt64(locator, zip64Offset, 8);
      locator.writeUInt32LE(1, 16);

      const end = Buffer.alloc(22);
      end.writeUInt32LE(EOCD_SIGNATURE, 0);
      end.writeUInt16LE(Math.min(count, MAX_UINT16), 8);
      end.writeUInt16LE(Math.min(count, MAX_UINT16), 10);
      end.writeUInt32LE(Math.min(directorySize, MAX_UINT32), 12);
      end.writeUInt32LE(Math.min(directoryOffset, MAX_UINT32), 16);
      await this.emit(Buffer.concat([zip64Record, locator, end]));
      this.readable.push(null);
    });
  }

  /** Abort the archive: the output is destroyed and no central directory is ever written. */
  abort(error?: Error): void {
    this.readable.destroy(error);
  }

  private assertOpen(): void {
    if (this.finalized) throw new KanbanError('TRANSFER_INVALID_DOCUMENT', 'The archive is already finalized.');
    if (this.readable.destroyed) throw aborted();
  }

  /** Run tasks strictly in call order; a failed task destroys the output so the archive cannot be completed. */
  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.chain.then(() => {
      if (this.readable.destroyed) throw aborted();
      return task();
    });
    this.chain = run.then(() => undefined, () => undefined);
    return run.catch((error: unknown) => {
      this.readable.destroy(error instanceof Error ? error : new Error(String(error)));
      throw error;
    });
  }

  private emit(chunk: Buffer): Promise<void> {
    if (this.readable.destroyed) return Promise.reject(aborted());
    this.offset += chunk.length;
    if (this.readable.push(chunk)) return Promise.resolve();
    return new Promise<void>((resolve, reject) => { this.waiter = { resolve, reject }; });
  }

  private async writeEntry(name: Buffer, method: number, source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>): Promise<void> {
    const flags = FLAG_DESCRIPTOR | FLAG_UTF8;
    const entryOffset = this.offset;
    const header = Buffer.alloc(30 + name.length + 20);
    header.writeUInt32LE(LOCAL_SIGNATURE, 0);
    header.writeUInt16LE(VERSION_NEEDED, 4);
    header.writeUInt16LE(flags, 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt16LE(DOS_TIME, 10);
    header.writeUInt16LE(DOS_DATE, 12);
    // The checksum and both sizes stay zero in the local header: the data descriptor carries them.
    header.writeUInt16LE(name.length, 26);
    header.writeUInt16LE(20, 28);
    name.copy(header, 30);
    // A ZIP64 extra field with zero sizes tells a reader that the descriptor uses 8-byte sizes.
    header.writeUInt16LE(0x0001, 30 + name.length);
    header.writeUInt16LE(16, 32 + name.length);
    await this.emit(header);

    let crc = 0;
    let size = 0;
    let compressed = 0;
    async function* slices(): AsyncGenerator<Buffer> {
      for await (const chunk of source as AsyncIterable<Uint8Array>) {
        if (!(chunk instanceof Uint8Array)) throw new TypeError('An archive entry source must yield binary chunks.');
        const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        for (let start = 0; start < bytes.length; start += WRITE_SLICE_BYTES) {
          const slice = bytes.subarray(start, Math.min(start + WRITE_SLICE_BYTES, bytes.length));
          crc = crc32(slice, crc);
          size += slice.length;
          yield slice;
        }
      }
    }

    if (method === METHOD_STORE) {
      for await (const slice of slices()) {
        compressed += slice.length;
        await this.emit(slice);
      }
    } else {
      const deflate = createDeflateRaw();
      pipeline(Readable.from(slices(), { objectMode: false }), deflate, () => undefined);
      for await (const piece of deflate as AsyncIterable<Buffer>) {
        compressed += piece.length;
        await this.emit(piece);
      }
    }

    const descriptor = Buffer.alloc(24);
    descriptor.writeUInt32LE(DESCRIPTOR_SIGNATURE, 0);
    descriptor.writeUInt32LE(crc, 4);
    writeUInt64(descriptor, compressed, 8);
    writeUInt64(descriptor, size, 16);
    await this.emit(descriptor);
    this.central.push(centralRecord(name, flags, method, crc, compressed, size, entryOffset));
  }
}

/** One validated central directory entry. */
export interface ZipEntry {
  name: string;
  method: ZipMethod;
  compressedSize: number;
  size: number;
  /** Where the local header starts in the file. */
  offset: number;
  crc32: number;
  /** True for a name that ends in a slash; such an entry carries no data. */
  directory: boolean;
}

const PREVIOUS_FORMAT_MESSAGE = 'This file is a workflow export in the previous gzip format, which is no longer supported. Export the boards again from the installation that holds them.';

function notZip(message: string): KanbanError {
  return new KanbanError('TRANSFER_NOT_ZIP', message);
}

function previousFormat(): KanbanError {
  return new KanbanError('TRANSFER_PREVIOUS_FORMAT', PREVIOUS_FORMAT_MESSAGE);
}

async function readHead(path: string, length: number): Promise<Buffer> {
  const handle = await openFile(path, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

function looksLikeZip(head: Buffer): boolean {
  return head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && ((head[2] === 3 && head[3] === 4) || (head[2] === 5 && head[3] === 6));
}

/** Whether the file starts like a ZIP archive: a local header, or the end record of an empty archive. */
export async function isZipFile(path: string): Promise<boolean> {
  return looksLikeZip(await readHead(path, 4));
}

/** Whether the file starts with the gzip magic number of a previous workflow export. */
export async function detectPreviousGzip(path: string): Promise<boolean> {
  return isPreviousGzipExport(await readHead(path, 2));
}

/** Refuse a previous gzip workflow export with the code TRANSFER_PREVIOUS_FORMAT. */
export async function assertNotPreviousGzip(path: string): Promise<void> {
  if (await detectPreviousGzip(path)) throw previousFormat();
}

async function readExact(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await handle.read(buffer, done, length - done, position + done);
    if (bytesRead === 0) throw invalid('The archive ends before an entry it declares; it may be truncated.');
    done += bytesRead;
  }
  return buffer;
}

function safeNumber(value: bigint, what: string): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw invalid('The archive declares a ' + what + ' that is out of range.');
  return Number(value);
}

/** Sequential reads of the central directory through one moving window, so a large directory is never loaded whole. */
class DirectoryWindow {
  private start = 0;
  private bytes: Buffer = Buffer.alloc(0);

  constructor(private readonly handle: FileHandle, private readonly end: number) {}

  async read(position: number, length: number): Promise<Buffer> {
    if (position + length > this.end) throw invalid('The central directory of the archive is damaged.');
    if (position < this.start || position + length > this.start + this.bytes.length) {
      const window = Math.min(Math.max(length, CENTRAL_WINDOW_BYTES), this.end - position);
      this.bytes = await readExact(this.handle, position, window);
      this.start = position;
    }
    return this.bytes.subarray(position - this.start, position - this.start + length);
  }
}

type WideField = 'size' | 'compressed' | 'offset' | 'disk';

function zip64Fields(extra: Buffer, wanted: WideField[]): Partial<Record<WideField, bigint>> {
  const found: Partial<Record<WideField, bigint>> = {};
  if (wanted.length === 0) return found;
  let cursor = 0;
  while (cursor + 4 <= extra.length) {
    const id = extra.readUInt16LE(cursor);
    const length = extra.readUInt16LE(cursor + 2);
    if (cursor + 4 + length > extra.length) throw invalid('An archive entry has a damaged extra field.');
    if (id === 0x0001) {
      let inner = cursor + 4;
      const limit = inner + length;
      for (const field of wanted) {
        if (field === 'disk') {
          if (inner + 4 > limit) throw invalid('An archive entry has a damaged ZIP64 field.');
          found.disk = BigInt(extra.readUInt32LE(inner)); inner += 4;
        } else {
          if (inner + 8 > limit) throw invalid('An archive entry has a damaged ZIP64 field.');
          found[field] = extra.readBigUInt64LE(inner); inner += 8;
        }
      }
      return found;
    }
    cursor += 4 + length;
  }
  throw invalid('An archive entry names a ZIP64 size but carries no ZIP64 field.');
}

/** Counts what a stream inflates and refuses more than the declared size, a size mismatch, or a wrong checksum. */
class EntryVerifier extends Transform {
  private seen = 0;
  private crc = 0;

  constructor(private readonly entry: ZipEntry) {
    super({ highWaterMark: 64 * 1024 });
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null, data?: Buffer) => void): void {
    this.seen += chunk.length;
    if (this.seen > this.entry.size) {
      callback(invalid('The archive entry "' + this.entry.name + '" holds more data than its declared ' + String(this.entry.size) + ' bytes.', { entry: this.entry.name }));
      return;
    }
    this.crc = crc32(chunk, this.crc);
    callback(null, chunk);
  }

  override _flush(callback: (error?: Error | null) => void): void {
    if (this.seen !== this.entry.size) {
      callback(invalid('The archive entry "' + this.entry.name + '" holds ' + String(this.seen) + ' bytes, not its declared ' + String(this.entry.size) + '.', { entry: this.entry.name }));
      return;
    }
    if (this.crc !== this.entry.crc32) {
      callback(invalid('The archive entry "' + this.entry.name + '" fails its checksum; the archive is damaged.', { entry: this.entry.name }));
      return;
    }
    callback();
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    callback(error === null || error instanceof KanbanError ? error : invalid('The archive entry "' + this.entry.name + '" is damaged: ' + error.message, { entry: this.entry.name }));
  }
}

async function* rawBytes(handle: FileHandle, start: number, length: number, sliceBytes: number): AsyncGenerator<Buffer> {
  let position = start;
  let remaining = length;
  while (remaining > 0) {
    const block = Buffer.allocUnsafe(Math.min(READ_BLOCK_BYTES, remaining));
    const { bytesRead } = await handle.read(block, 0, block.length, position);
    if (bytesRead === 0) throw invalid('The archive ends inside an entry; it may be truncated.');
    for (let at = 0; at < bytesRead; at += sliceBytes) yield block.subarray(at, Math.min(at + sliceBytes, bytesRead));
    position += bytesRead;
    remaining -= bytesRead;
  }
}

interface LocatedEntry { entry: ZipEntry; dataOffset: number }

/**
 * A seekable ZIP reader over one file.
 *
 * open() validates the whole directory before anything is read: the end
 * records, every entry's name, size, method and flags, and each local header
 * against its central entry. An entry's data is then streamed on demand through
 * openEntry(), which never loads it whole.
 */
export class ZipArchiveReader {
  readonly entries: readonly ZipEntry[];
  private readonly located: Map<string, LocatedEntry>;
  private closed = false;

  private constructor(private readonly handle: FileHandle, located: LocatedEntry[]) {
    this.entries = located.map(item => item.entry);
    this.located = new Map(located.map(item => [item.entry.name, item]));
  }

  /** Open and validate an archive; refuses a file that is not a safe, complete ZIP. */
  static async open(path: string): Promise<ZipArchiveReader> {
    const handle = await openFile(path, 'r');
    try {
      return new ZipArchiveReader(handle, await ZipArchiveReader.readDirectory(handle));
    } catch (error) {
      await handle.close().catch(() => undefined);
      throw error;
    }
  }

  has(name: string): boolean { return this.located.has(name); }

  entry(name: string): ZipEntry | undefined { return this.located.get(name)?.entry; }

  /** Stream one entry's bytes, inflated and verified against its declared size and checksum. */
  openEntry(name: string): Readable {
    const found = this.located.get(name);
    if (found === undefined) throw new KanbanError('TRANSFER_INVALID_DOCUMENT', 'The archive has no entry "' + name + '".', { entry: name });
    if (this.closed) throw new KanbanError('TRANSFER_INVALID_DOCUMENT', 'The archive is already closed.');
    const { entry, dataOffset } = found;
    const verifier = new EntryVerifier(entry);
    if (entry.method === 'store') {
      pipeline(Readable.from(rawBytes(this.handle, dataOffset, entry.compressedSize, READ_BLOCK_BYTES), { objectMode: false }), verifier, () => undefined);
    } else {
      pipeline(Readable.from(rawBytes(this.handle, dataOffset, entry.compressedSize, INFLATE_SLICE_BYTES), { objectMode: false }), createInflateRaw(), verifier, () => undefined);
    }
    return verifier;
  }

  /** Read a small entry whole; refuses one larger than maxBytes (declared or actual) with TRANSFER_TOO_LARGE. */
  async readEntryBuffer(name: string, maxBytes: number): Promise<Buffer> {
    const found = this.located.get(name);
    if (found === undefined) throw new KanbanError('TRANSFER_INVALID_DOCUMENT', 'The archive has no entry "' + name + '".', { entry: name });
    const tooLarge = (): KanbanError => new KanbanError('TRANSFER_TOO_LARGE', 'The archive entry "' + name + '" is larger than the ' + String(maxBytes) + ' bytes allowed for it.', { entry: name, limit: maxBytes });
    if (found.entry.size > maxBytes) throw tooLarge();
    const stream = this.openEntry(name);
    const parts: Buffer[] = [];
    let total = 0;
    try {
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        total += chunk.length;
        if (total > maxBytes) throw tooLarge();
        parts.push(chunk);
      }
    } finally {
      stream.destroy();
    }
    return Buffer.concat(parts, total);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.handle.close();
  }

  private static async readDirectory(handle: FileHandle): Promise<LocatedEntry[]> {
    const { size: fileSize } = await handle.stat();
    if (fileSize === 0) throw notZip('The chosen file is empty.');
    const head = await readExact(handle, 0, Math.min(4, fileSize));
    if (isPreviousGzipExport(head)) throw previousFormat();
    if (!looksLikeZip(head)) throw notZip('The chosen file is not a ZIP archive.');

    // End of central directory: the last 22 bytes, or earlier when the archive carries a comment.
    const tailLength = Math.min(fileSize, 22 + MAX_UINT16);
    const tailStart = fileSize - tailLength;
    const tail = await readExact(handle, tailStart, tailLength);
    let eocd = -1;
    for (let index = tail.length - 22; index >= 0; index -= 1) {
      if (tail.readUInt32LE(index) === EOCD_SIGNATURE && index + 22 + tail.readUInt16LE(index + 20) === tail.length) { eocd = index; break; }
    }
    if (eocd < 0) throw notZip('The chosen file is not a complete ZIP archive; it may be truncated.');
    const eocdPosition = tailStart + eocd;
    let diskNumber = tail.readUInt16LE(eocd + 4);
    let directoryDisk = tail.readUInt16LE(eocd + 6);
    let entriesOnDisk = BigInt(tail.readUInt16LE(eocd + 8));
    let entryCount = BigInt(tail.readUInt16LE(eocd + 10));
    let directorySize = BigInt(tail.readUInt32LE(eocd + 12));
    let directoryOffset = BigInt(tail.readUInt32LE(eocd + 16));
    let directoryLimit = eocdPosition;

    const saturated = tail.readUInt16LE(eocd + 8) === MAX_UINT16 || tail.readUInt16LE(eocd + 10) === MAX_UINT16 || tail.readUInt32LE(eocd + 12) === MAX_UINT32 || tail.readUInt32LE(eocd + 16) === MAX_UINT32;
    let locatorBytes: Buffer | null = null;
    if (eocdPosition >= 20) {
      const candidate = await readExact(handle, eocdPosition - 20, 20);
      if (candidate.readUInt32LE(0) === ZIP64_LOCATOR_SIGNATURE) locatorBytes = candidate;
    }
    if (locatorBytes === null && saturated) throw invalid('The archive needs ZIP64 end records that it does not carry.');
    if (locatorBytes !== null) {
      if (locatorBytes.readUInt32LE(16) > 1 || locatorBytes.readUInt32LE(4) !== 0) throw invalid('The archive spans several disks, which is not supported.');
      const zip64Position = safeNumber(locatorBytes.readBigUInt64LE(8), 'ZIP64 record position');
      if (zip64Position + 56 > eocdPosition - 20) throw invalid('The ZIP64 end record of the archive is damaged.');
      const record = await readExact(handle, zip64Position, 56);
      if (record.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) throw invalid('The ZIP64 end record of the archive is damaged.');
      diskNumber = record.readUInt32LE(16);
      directoryDisk = record.readUInt32LE(20);
      entriesOnDisk = record.readBigUInt64LE(24);
      entryCount = record.readBigUInt64LE(32);
      directorySize = record.readBigUInt64LE(40);
      directoryOffset = record.readBigUInt64LE(48);
      directoryLimit = zip64Position;
    }
    if (diskNumber !== 0 || directoryDisk !== 0 || entriesOnDisk !== entryCount) throw invalid('The archive spans several disks, which is not supported.');
    if (entryCount > BigInt(ARCHIVE_MAX_ENTRIES)) {
      throw new KanbanError('TRANSFER_TOO_LARGE', 'The archive holds more than the ' + String(ARCHIVE_MAX_ENTRIES) + ' entries an import accepts.', { limit: ARCHIVE_MAX_ENTRIES });
    }
    const count = Number(entryCount);
    const directoryStart = safeNumber(directoryOffset, 'directory position');
    const directoryBytes = safeNumber(directorySize, 'directory size');
    const directoryEnd = directoryStart + directoryBytes;
    if (directoryEnd > directoryLimit || directoryBytes < count * 46) throw invalid('The central directory of the archive is damaged.');

    const window = new DirectoryWindow(handle, directoryEnd);
    const seen = new Set<string>();
    const located: LocatedEntry[] = [];
    let cursor = directoryStart;
    for (let index = 0; index < count; index += 1) {
      const fixed = await window.read(cursor, 46);
      if (fixed.readUInt32LE(0) !== CENTRAL_SIGNATURE) throw invalid('The central directory of the archive is damaged.');
      const flags = fixed.readUInt16LE(8);
      const methodCode = fixed.readUInt16LE(10);
      const crc = fixed.readUInt32LE(16);
      const compressed32 = fixed.readUInt32LE(20);
      const size32 = fixed.readUInt32LE(24);
      const nameLength = fixed.readUInt16LE(28);
      const extraLength = fixed.readUInt16LE(30);
      const commentLength = fixed.readUInt16LE(32);
      const disk16 = fixed.readUInt16LE(34);
      const offset32 = fixed.readUInt32LE(42);
      const variable = await window.read(cursor + 46, nameLength + extraLength);
      const nameBytes = Buffer.from(variable.subarray(0, nameLength));
      const extra = Buffer.from(variable.subarray(nameLength));
      cursor += 46 + nameLength + extraLength + commentLength;
      if (cursor > directoryEnd) throw invalid('The central directory of the archive is damaged.');

      let name: string;
      try { name = new TextDecoder('utf-8', { fatal: true }).decode(nameBytes); }
      catch { throw new KanbanError('TRANSFER_UNSAFE_ENTRY', 'An archive entry name is not valid UTF-8.'); }
      assertSafeEntryName(name);
      if (seen.has(name)) throw new KanbanError('TRANSFER_UNSAFE_ENTRY', 'The archive entry "' + name + '" appears more than once.', { entry: name });
      seen.add(name);
      if ((flags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION | FLAG_MASKED_HEADER)) !== 0) throw invalid('The archive entry "' + name + '" is encrypted, which is not supported.', { entry: name });
      if (methodCode !== METHOD_STORE && methodCode !== METHOD_DEFLATE) throw invalid('The archive entry "' + name + '" uses compression method ' + String(methodCode) + '; only stored and deflate entries are supported.', { entry: name });

      const wanted: WideField[] = [];
      if (size32 === MAX_UINT32) wanted.push('size');
      if (compressed32 === MAX_UINT32) wanted.push('compressed');
      if (offset32 === MAX_UINT32) wanted.push('offset');
      if (disk16 === MAX_UINT16) wanted.push('disk');
      const wide = zip64Fields(extra, wanted);
      if ((wide.disk ?? BigInt(disk16)) !== 0n) throw invalid('The archive spans several disks, which is not supported.');
      const entrySize = wide.size ?? BigInt(size32);
      if (entrySize > BigInt(ARCHIVE_MAX_ENTRY_BYTES)) {
        throw new KanbanError('TRANSFER_TOO_LARGE', 'The archive entry "' + name + '" declares more than the ' + String(ARCHIVE_MAX_ENTRY_BYTES) + ' bytes an import inflates.', { entry: name, limit: ARCHIVE_MAX_ENTRY_BYTES });
      }
      const size = safeNumber(entrySize, 'entry size');
      const compressedSize = safeNumber(wide.compressed ?? BigInt(compressed32), 'entry size');
      const offset = safeNumber(wide.offset ?? BigInt(offset32), 'entry position');
      if (methodCode === METHOD_STORE && compressedSize !== size) throw invalid('The stored archive entry "' + name + '" declares different compressed and plain sizes.', { entry: name });
      if (offset >= directoryStart) throw invalid('The archive entry "' + name + '" starts inside the central directory.', { entry: name });

      const entry: ZipEntry = { name, method: methodCode === METHOD_STORE ? 'store' : 'deflate', compressedSize, size, offset, crc32: crc, directory: name.endsWith('/') };
      const dataOffset = await ZipArchiveReader.checkLocalHeader(handle, entry, nameBytes, flags, methodCode, directoryStart, wide);
      located.push({ entry, dataOffset });
    }
    if (cursor !== directoryEnd) throw invalid('The central directory of the archive does not match its declared size.');
    return located;
  }

  /** Compare an entry's local header with its central record and return where its data begins. */
  private static async checkLocalHeader(handle: FileHandle, entry: ZipEntry, nameBytes: Buffer, flags: number, methodCode: number, directoryStart: number, wide: Partial<Record<WideField, bigint>>): Promise<number> {
    const mismatch = (): KanbanError => invalid('The local header of the archive entry "' + entry.name + '" does not match the central directory.', { entry: entry.name });
    if (entry.offset + 30 + nameBytes.length > directoryStart) throw mismatch();
    const local = await readExact(handle, entry.offset, 30 + nameBytes.length);
    if (local.readUInt32LE(0) !== LOCAL_SIGNATURE) throw mismatch();
    const localFlags = local.readUInt16LE(6);
    if (((localFlags ^ flags) & FLAG_ENCRYPTED) !== 0 || local.readUInt16LE(8) !== methodCode) throw mismatch();
    if (local.readUInt16LE(26) !== nameBytes.length || !local.subarray(30).equals(nameBytes)) throw mismatch();
    if ((localFlags & FLAG_DESCRIPTOR) === 0) {
      const localCompressed = local.readUInt32LE(18);
      const localSize = local.readUInt32LE(22);
      if (local.readUInt32LE(14) !== entry.crc32) throw mismatch();
      if (localCompressed !== MAX_UINT32 && wide.compressed === undefined && localCompressed !== entry.compressedSize) throw mismatch();
      if (localSize !== MAX_UINT32 && wide.size === undefined && localSize !== entry.size) throw mismatch();
    }
    const dataOffset = entry.offset + 30 + nameBytes.length + local.readUInt16LE(28);
    if (dataOffset + entry.compressedSize > directoryStart) throw invalid('The archive entry "' + entry.name + '" extends into the central directory.', { entry: entry.name });
    return dataOffset;
  }
}
