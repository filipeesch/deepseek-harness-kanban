import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';
import { promisify } from 'node:util';
import * as zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ARCHIVE_MAX_ENTRY_BYTES } from '../../src/domain/workflow-transfer/archive-format.js';
import { detectPreviousGzip, isZipFile, ZipArchiveReader, ZipArchiveWriter, type ZipMethod } from '../../src/host/workflow-transfer/zip.js';

const run = promisify(execFile);
const GIB = 1024 * 1024 * 1024;

let directory: string;
beforeAll(async () => { directory = await mkdtemp(join(tmpdir(), 'dsh-zip-')); });
afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

let counter = 0;
const pathFor = (label: string): string => join(directory, String(counter++) + '-' + label);

async function collect(writer: ZipArchiveWriter): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const chunk of writer.readable as AsyncIterable<Buffer>) parts.push(chunk);
  return Buffer.concat(parts);
}

interface Spec { name: string; data: Buffer | string; method?: ZipMethod }

async function build(specs: Spec[]): Promise<Buffer> {
  const writer = new ZipArchiveWriter();
  const output = collect(writer);
  for (const spec of specs) await writer.addBuffer(spec.name, spec.data, { method: spec.method ?? 'deflate' });
  await writer.finalize();
  return output;
}

async function toFile(label: string, bytes: Buffer): Promise<string> {
  const path = pathFor(label);
  await writeFile(path, bytes);
  return path;
}

async function failure(promise: Promise<unknown> | (() => Promise<unknown>)): Promise<{ code?: string; message: string }> {
  try { await (typeof promise === 'function' ? promise() : promise); } catch (error) { return error as { code?: string; message: string }; }
  throw new Error('Expected a refusal.');
}

async function readAll(stream: AsyncIterable<Buffer>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const chunk of stream) parts.push(chunk);
  return Buffer.concat(parts);
}

/** A hand-built classic ZIP for the malformed cases: every header field can be forced. */
interface RawEntry {
  name: string;
  data: Buffer;
  method?: number;
  flags?: number;
  /** Bytes stored after the local header; defaults to the data as is (stored) or deflated. */
  payload?: Buffer;
  crc?: number;
  declaredSize?: number;
  declaredCompressed?: number;
  localName?: string;
}

function rawZip(entries: RawEntry[], options: { disk?: number } = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const method = entry.method ?? 0;
    const payload = entry.payload ?? (method === 8 ? zlib.deflateRawSync(entry.data) : entry.data);
    const crc = entry.crc ?? zlib.crc32(entry.data);
    const size = entry.declaredSize ?? entry.data.length;
    const compressed = entry.declaredCompressed ?? payload.length;
    const name = Buffer.from(entry.name, 'utf8');
    const localName = Buffer.from(entry.localName ?? entry.name, 'utf8');
    const local = Buffer.alloc(30 + localName.length);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(entry.flags ?? 0x0800, 6); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed, 18); local.writeUInt32LE(size, 22); local.writeUInt16LE(localName.length, 26);
    localName.copy(local, 30);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(entry.flags ?? 0x0800, 8); central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(compressed, 20); central.writeUInt32LE(size, 24); central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    locals.push(local, payload); centrals.push(central);
    offset += local.length + payload.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(options.disk ?? 0, 4); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

describe('zlib prerequisites', () => {
  it('provides crc32 on the supported Node range', () => {
    expect(typeof zlib.crc32).toBe('function');
    expect(zlib.crc32('123456789')).toBe(0xcbf43926);
  });
});

describe('zip round trip', () => {
  it('writes and reads stored, deflated, empty and unicode entries', async () => {
    const json = JSON.stringify({ rows: Array.from({ length: 500 }, (_, index) => ({ index, text: 'repeated text' })) });
    const binary = Buffer.from(Array.from({ length: 4096 }, (_, index) => (index * 31) % 251));
    const path = await toFile('round.zip', await build([
      { name: 'manifest.json', data: json },
      { name: 'tasks/t1/branch.bundle', data: binary, method: 'store' },
      { name: 'empty.txt', data: '' },
      { name: 'empty-stored.bin', data: Buffer.alloc(0), method: 'store' },
      { name: 'unicode/\u00e7\u00e3o-\u65e5\u672c\u8a9e-\ud83d\ude80.txt', data: 'olá' },
    ]));
    const reader = await ZipArchiveReader.open(path);
    try {
      expect(reader.entries.map(entry => entry.name)).toEqual(['manifest.json', 'tasks/t1/branch.bundle', 'empty.txt', 'empty-stored.bin', 'unicode/\u00e7\u00e3o-\u65e5\u672c\u8a9e-\ud83d\ude80.txt']);
      expect(reader.entry('manifest.json')).toMatchObject({ method: 'deflate', size: Buffer.byteLength(json), crc32: zlib.crc32(json) });
      expect(reader.entry('manifest.json')!.compressedSize).toBeLessThan(Buffer.byteLength(json));
      expect(reader.entry('tasks/t1/branch.bundle')).toMatchObject({ method: 'store', size: 4096, compressedSize: 4096 });
      expect((await reader.readEntryBuffer('manifest.json', 1_000_000)).toString('utf8')).toBe(json);
      expect(await readAll(reader.openEntry('tasks/t1/branch.bundle'))).toEqual(binary);
      expect((await reader.readEntryBuffer('empty.txt', 10)).length).toBe(0);
      expect((await reader.readEntryBuffer('empty-stored.bin', 10)).length).toBe(0);
      expect((await reader.readEntryBuffer('unicode/\u00e7\u00e3o-\u65e5\u672c\u8a9e-\ud83d\ude80.txt', 10)).toString('utf8')).toBe('olá');
    } finally { await reader.close(); }
  });

  it('writes streamed entries across many chunks', async () => {
    const writer = new ZipArchiveWriter();
    const output = collect(writer);
    async function* chunks(): AsyncGenerator<Buffer> { for (let index = 0; index < 50; index += 1) yield Buffer.from('line ' + String(index) + '\n'.repeat(1000)); }
    await writer.addStream('log.txt', chunks());
    await writer.addStream('log2.txt', chunks(), { method: 'store' });
    await writer.finalize();
    const reader = await ZipArchiveReader.open(await toFile('stream.zip', await output));
    try {
      const expected = await readAll(chunks());
      expect(await readAll(reader.openEntry('log.txt'))).toEqual(expected);
      expect(await readAll(reader.openEntry('log2.txt'))).toEqual(expected);
    } finally { await reader.close(); }
  });

  it('produces identical bytes for identical input', async () => {
    const specs: Spec[] = [
      { name: 'manifest.json', data: '{"a":1}' },
      { name: 'x/y.bin', data: Buffer.alloc(100_000, 7), method: 'store' },
      { name: 'done.json', data: '{"complete":true}' },
    ];
    const first = await build(specs);
    const second = await build(specs);
    expect(second.equals(first)).toBe(true);
    // The fixed DOS timestamp 1980-01-01 00:00:00 sits in the first local header.
    expect(first.readUInt16LE(10)).toBe(0);
    expect(first.readUInt16LE(12)).toBe(0x21);
  });

  it('refuses unsafe and duplicate names when writing', async () => {
    const writer = new ZipArchiveWriter();
    void collect(writer).catch(() => undefined);
    await writer.addBuffer('ok.txt', 'x');
    expect((await failure(writer.addBuffer('ok.txt', 'y'))).message).toContain('twice');
    expect((await failure(writer.addBuffer('../evil', 'y'))).code).toBe('TRANSFER_UNSAFE_ENTRY');
    expect((await failure(writer.addBuffer('/abs', 'y'))).code).toBe('TRANSFER_UNSAFE_ENTRY');
    await writer.finalize();
    expect((await failure(writer.addBuffer('late.txt', 'y'))).message).toContain('finalized');
  });

  it('leaves no readable archive when aborted before finalize', async () => {
    const writer = new ZipArchiveWriter();
    const path = pathFor('aborted.zip');
    const piped = pipeline(writer.readable, createWriteStream(path)).catch(() => undefined);
    await writer.addBuffer('manifest.json', '{}');
    async function* failing(): AsyncGenerator<Buffer> { yield Buffer.from('some bytes'); throw new Error('collector failed'); }
    expect((await failure(writer.addStream('tasks/a.json', failing()))).message).toBe('collector failed');
    expect((await failure(writer.finalize())).code).toBe('TRANSFER_ABORTED');
    await piped;
    const bytes = await readFile(path);
    expect(bytes.includes(Buffer.from([0x50, 0x4b, 0x01, 0x02]))).toBe(false);
    expect((await failure(ZipArchiveReader.open(path))).code).toBe('TRANSFER_NOT_ZIP');
  });

  it('leaves no central directory when the output is destroyed mid-entry', async () => {
    const writer = new ZipArchiveWriter();
    const path = pathFor('destroyed.zip');
    const sink = createWriteStream(path);
    const piped = pipeline(writer.readable, sink).catch(() => undefined);
    const zeros = Buffer.alloc(1024 * 1024);
    let produced = 0;
    async function* endless(): AsyncGenerator<Buffer> { for (;;) { produced += 1; if (produced === 20) writer.abort(); yield zeros; } }
    expect((await failure(writer.addStream('big.bin', endless(), { method: 'store' }))).code).toBe('TRANSFER_ABORTED');
    await piped;
    expect(produced).toBeLessThan(200);
    expect((await readFile(path)).includes(Buffer.from([0x50, 0x4b, 0x01, 0x02]))).toBe(false);
    expect((await failure(ZipArchiveReader.open(path))).code).toMatch(/^TRANSFER_/);
  });
});

describe('head checks', () => {
  it('recognizes a zip and a previous gzip export', async () => {
    const zip = await toFile('head.zip', await build([{ name: 'a', data: 'x' }]));
    const gzip = await toFile('head.gz', zlib.gzipSync('{"format":"x"}'));
    expect(await isZipFile(zip)).toBe(true);
    expect(await isZipFile(gzip)).toBe(false);
    expect(await detectPreviousGzip(gzip)).toBe(true);
    expect(await detectPreviousGzip(zip)).toBe(false);
    const refusal = await failure(ZipArchiveReader.open(gzip));
    expect(refusal.code).toBe('TRANSFER_PREVIOUS_FORMAT');
    expect(refusal.message).toContain('no longer supported');
  });
});

describe('malformed archives', () => {
  it('refuses a file that is not a zip, empty, or truncated', async () => {
    expect((await failure(ZipArchiveReader.open(await toFile('text.txt', Buffer.from('hello world, not a zip'))))).code).toBe('TRANSFER_NOT_ZIP');
    expect((await failure(ZipArchiveReader.open(await toFile('empty.bin', Buffer.alloc(0))))).code).toBe('TRANSFER_NOT_ZIP');
    const good = await build([{ name: 'manifest.json', data: '{"a":1}'.repeat(100) }, { name: 'b.bin', data: Buffer.alloc(5000, 3), method: 'store' }]);
    expect((await failure(ZipArchiveReader.open(await toFile('trunc.zip', good.subarray(0, good.length - 40))))).code).toBe('TRANSFER_NOT_ZIP');
    expect((await failure(ZipArchiveReader.open(await toFile('trunc-half.zip', good.subarray(0, Math.floor(good.length / 2)))))).code).toBe('TRANSFER_NOT_ZIP');
  });

  it('refuses unsafe names', async () => {
    const data = Buffer.from('x');
    for (const name of ['../evil.txt', 'a/../../evil.txt', '/etc/passwd', 'C:/windows/x', 'a\\b', 'a//b', './a']) {
      const refusal = await failure(ZipArchiveReader.open(await toFile('unsafe.zip', rawZip([{ name, data }]))));
      expect(refusal.code, name).toBe('TRANSFER_UNSAFE_ENTRY');
    }
  });

  it('refuses duplicate names', async () => {
    const data = Buffer.from('x');
    expect((await failure(ZipArchiveReader.open(await toFile('dup.zip', rawZip([{ name: 'a.json', data }, { name: 'b.json', data }, { name: 'a.json', data }]))))).code).toBe('TRANSFER_UNSAFE_ENTRY');
  });

  it('refuses encrypted entries, unknown methods and multi-disk archives', async () => {
    const data = Buffer.from('secret');
    expect((await failure(ZipArchiveReader.open(await toFile('enc.zip', rawZip([{ name: 'a', data, flags: 0x0801 }]))))).message).toContain('encrypted');
    expect((await failure(ZipArchiveReader.open(await toFile('strong.zip', rawZip([{ name: 'a', data, flags: 0x0840 }]))))).message).toContain('encrypted');
    const method = await failure(ZipArchiveReader.open(await toFile('method.zip', rawZip([{ name: 'a', data, method: 12 }]))));
    expect(method.code).toBe('TRANSFER_INVALID_DOCUMENT');
    expect(method.message).toContain('method 12');
    const disks = await failure(ZipArchiveReader.open(await toFile('disks.zip', rawZip([{ name: 'a', data }], { disk: 1 }))));
    expect(disks.message).toContain('several disks');
  });

  it('refuses a central and local header mismatch', async () => {
    const refusal = await failure(ZipArchiveReader.open(await toFile('mismatch.zip', rawZip([{ name: 'a.json', data: Buffer.from('x'), localName: 'b.json' }]))));
    expect(refusal.message).toContain('does not match');
  });

  it('refuses an entry that declares more than the per-entry limit', async () => {
    const bytes = rawZip([{ name: 'a.bin', data: Buffer.from('x') }]);
    // Switch the central record to ZIP64 sizes declaring one byte above the limit.
    const centralAt = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    const extra = Buffer.alloc(20);
    extra.writeUInt16LE(1, 0); extra.writeUInt16LE(16, 2);
    extra.writeBigUInt64LE(BigInt(ARCHIVE_MAX_ENTRY_BYTES) + 1n, 4);
    extra.writeBigUInt64LE(1n, 12);
    const record = Buffer.from(bytes.subarray(centralAt, centralAt + 46 + 5));
    record.writeUInt32LE(0xffffffff, 24); record.writeUInt32LE(0xffffffff, 20); record.writeUInt16LE(extra.length, 30);
    const directory = Buffer.concat([record, extra]);
    const end = Buffer.from(bytes.subarray(bytes.length - 22));
    end.writeUInt32LE(directory.length, 12);
    const forged = Buffer.concat([bytes.subarray(0, centralAt), directory, end]);
    const refusal = await failure(ZipArchiveReader.open(await toFile('huge.zip', forged)));
    expect(refusal.code).toBe('TRANSFER_TOO_LARGE');
  });

  it('refuses an entry whose declared size is smaller than its inflated data', async () => {
    const data = Buffer.alloc(10_000, 9);
    const reader = await ZipArchiveReader.open(await toFile('under.zip', rawZip([{ name: 'a.bin', data, method: 8, declaredSize: 100 }])));
    try {
      const refusal = await failure(readAll(reader.openEntry('a.bin')));
      expect(refusal.code).toBe('TRANSFER_INVALID_DOCUMENT');
      expect(refusal.message).toContain('more data than its declared 100');
    } finally { await reader.close(); }
  });

  it('refuses an entry whose declared size is larger than its data', async () => {
    const data = Buffer.alloc(100, 9);
    const reader = await ZipArchiveReader.open(await toFile('over.zip', rawZip([{ name: 'a.bin', data, method: 8, declaredSize: 5000 }])));
    try {
      expect((await failure(readAll(reader.openEntry('a.bin')))).message).toContain('not its declared 5000');
    } finally { await reader.close(); }
  });

  it('refuses a stored entry with a bad checksum, and a corrupt deflate stream', async () => {
    const data = Buffer.from('payload bytes');
    const reader = await ZipArchiveReader.open(await toFile('crc.zip', rawZip([
      { name: 'stored.bin', data, crc: 12345 },
      { name: 'deflated.bin', data, method: 8, crc: 12345 },
      { name: 'garbage.bin', data, method: 8, payload: Buffer.alloc(40, 0xff) },
    ])));
    try {
      expect((await failure(readAll(reader.openEntry('stored.bin')))).message).toContain('checksum');
      expect((await failure(readAll(reader.openEntry('deflated.bin')))).message).toContain('checksum');
      expect((await failure(readAll(reader.openEntry('garbage.bin')))).code).toBe('TRANSFER_INVALID_DOCUMENT');
    } finally { await reader.close(); }
  });

  it('refuses a small-entry read past the allowed size', async () => {
    const path = await toFile('toolarge.zip', await build([{ name: 'm.json', data: 'x'.repeat(10_000) }]));
    const reader = await ZipArchiveReader.open(path);
    try {
      expect((await failure(reader.readEntryBuffer('m.json', 100))).code).toBe('TRANSFER_TOO_LARGE');
      expect((await reader.readEntryBuffer('m.json', 10_000)).length).toBe(10_000);
    } finally { await reader.close(); }
  });

  it('refuses a small-entry read when the data inflates past a forged size', async () => {
    const reader = await ZipArchiveReader.open(await toFile('forged.zip', rawZip([{ name: 'a.bin', data: Buffer.alloc(100_000, 1), method: 8, declaredSize: 50 }])));
    try {
      expect((await failure(reader.readEntryBuffer('a.bin', 1000))).code).toBe('TRANSFER_INVALID_DOCUMENT');
    } finally { await reader.close(); }
  });

  it('refuses more entries than an import accepts', async () => {
    const bytes = rawZip([{ name: 'a', data: Buffer.from('x') }]);
    const end = bytes.length - 22;
    // A classic end record cannot count beyond 65535; the ZIP64 record can, and 1,000,001 is over the limit.
    const zip64 = Buffer.alloc(56 + 20);
    zip64.writeUInt32LE(0x06064b50, 0); zip64.writeBigUInt64LE(44n, 4); zip64.writeBigUInt64LE(1_000_001n, 24); zip64.writeBigUInt64LE(1_000_001n, 32);
    zip64.writeBigUInt64LE(BigInt(bytes.readUInt32LE(end + 12)), 40); zip64.writeBigUInt64LE(BigInt(bytes.readUInt32LE(end + 16)), 48);
    zip64.writeUInt32LE(0x07064b50, 56); zip64.writeBigUInt64LE(BigInt(end), 64); zip64.writeUInt32LE(1, 72);
    const refusal = await failure(ZipArchiveReader.open(await toFile('many.zip', Buffer.concat([bytes.subarray(0, end), zip64, bytes.subarray(end)]))));
    expect(refusal.code).toBe('TRANSFER_TOO_LARGE');
  });
});

async function tool(command: string, args: string[]): Promise<{ stdout: string } | null> {
  try { return await run(command, args, { maxBuffer: 64 * 1024 * 1024 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}

describe('interoperability', () => {
  const sample: Spec[] = [
    { name: 'manifest.json', data: JSON.stringify({ hello: 'world', list: Array.from({ length: 300 }, (_, index) => index) }) },
    { name: 'tasks/a/branch.bundle', data: Buffer.from(Array.from({ length: 70_000 }, (_, index) => (index * 7) % 256)), method: 'store' },
    { name: 'tasks/a/ol\u00e1-\u65e5\u672c.txt', data: 'unicode name' },
    { name: 'empty.txt', data: '' },
    { name: 'done.json', data: '{"complete":true}' },
  ];

  it('is read by unzip -t', async (context) => {
    const path = await toFile('interop-unzip.zip', await build(sample));
    const result = await tool('unzip', ['-t', path]);
    if (result === null) return context.skip();
    expect(result.stdout).toContain('No errors detected');
  });

  it('is read by python zipfile', async (context) => {
    const path = await toFile('interop-python.zip', await build(sample));
    const script = [
      'import zipfile, sys, json',
      'z = zipfile.ZipFile(sys.argv[1])',
      'assert z.testzip() is None',
      'print(json.dumps({i.filename: len(z.read(i)) for i in z.infolist()}))',
    ].join('\n');
    const result = await tool('python3', ['-c', script, path]);
    if (result === null) return context.skip();
    const sizes = JSON.parse(result.stdout) as Record<string, number>;
    expect(Object.keys(sizes)).toEqual(sample.map(spec => spec.name));
    expect(sizes['tasks/a/branch.bundle']).toBe(70_000);
    expect(sizes['empty.txt']).toBe(0);
  });

  it('reads an archive written by python zipfile', async (context) => {
    const path = pathFor('by-python.zip');
    const script = [
      'import zipfile, sys',
      'z = zipfile.ZipFile(sys.argv[1], "w")',
      'z.writestr("manifest.json", "{\\"a\\": 1}" * 200, zipfile.ZIP_DEFLATED)',
      'z.writestr("raw.bin", bytes(range(256)) * 40, zipfile.ZIP_STORED)',
      'z.writestr("sub/ol\\u00e1.txt", "unicode", zipfile.ZIP_DEFLATED)',
      'z.writestr("empty.txt", "")',
      'z.close()',
    ].join('\n');
    if (await tool('python3', ['-c', script, path]) === null) return context.skip();
    const reader = await ZipArchiveReader.open(path);
    try {
      expect(reader.entries.map(entry => entry.name)).toEqual(['manifest.json', 'raw.bin', 'sub/ol\u00e1.txt', 'empty.txt']);
      expect((await reader.readEntryBuffer('manifest.json', 100_000)).toString('utf8')).toBe('{"a": 1}'.repeat(200));
      expect(await readAll(reader.openEntry('raw.bin'))).toEqual(Buffer.concat(Array.from({ length: 40 }, () => Buffer.from(Array.from({ length: 256 }, (_, index) => index)))));
      expect((await reader.readEntryBuffer('sub/ol\u00e1.txt', 100)).toString('utf8')).toBe('unicode');
      expect((await reader.readEntryBuffer('empty.txt', 100)).length).toBe(0);
    } finally { await reader.close(); }
  });

  it('reads an archive written by the zip tool', async (context) => {
    const source = pathFor('zip-source');
    await writeFile(source, 'zip tool content\n'.repeat(500));
    const path = pathFor('by-zip.zip');
    const result = await tool('zip', ['-q', '-j', path, source]);
    if (result === null) return context.skip();
    const reader = await ZipArchiveReader.open(path);
    try {
      const entry = reader.entries[0]!;
      expect(entry.method).toBe('deflate');
      expect((await reader.readEntryBuffer(entry.name, 1_000_000)).toString('utf8')).toBe('zip tool content\n'.repeat(500));
    } finally { await reader.close(); }
  });
});

/** Zeros as a stream of one shared chunk, so generating the data allocates nothing. */
async function* zeros(total: number, chunkBytes = 1024 * 1024): AsyncGenerator<Buffer> {
  const chunk = Buffer.alloc(chunkBytes);
  let remaining = total;
  while (remaining > 0) {
    const size = Math.min(remaining, chunkBytes);
    yield size === chunkBytes ? chunk : chunk.subarray(0, size);
    remaining -= size;
  }
}

class Counter extends Writable {
  bytes = 0;
  crc = 0;
  override _write(chunk: Buffer, _encoding: BufferEncoding, callback: () => void): void { this.bytes += chunk.length; this.crc = zlib.crc32(chunk, this.crc); callback(); }
}

describe('large entries', () => {
  it('keeps memory bounded while streaming a 300 MB entry through writer and reader', async () => {
    const total = 300 * 1024 * 1024;
    const path = pathFor('memory.zip');
    const baseline = process.memoryUsage().rss;
    let peak = baseline;
    const sampler = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 20);
    try {
      const writer = new ZipArchiveWriter();
      const piped = pipeline(writer.readable, createWriteStream(path));
      await writer.addStream('big.bin', zeros(total), { method: 'deflate' });
      await writer.addStream('big-stored.bin', zeros(total), { method: 'store' });
      await writer.finalize();
      await piped;
      const reader = await ZipArchiveReader.open(path);
      try {
        for (const name of ['big.bin', 'big-stored.bin']) {
          const counter = new Counter();
          await pipeline(reader.openEntry(name), counter);
          expect(counter.bytes).toBe(total);
        }
      } finally { await reader.close(); }
    } finally { clearInterval(sampler); }
    const growth = peak - baseline;
    expect(growth, 'rss growth ' + String(Math.round(growth / 1024 / 1024)) + ' MB').toBeLessThan(100 * 1024 * 1024);
  }, 120_000);

  const skipLarge = process.env.DSH_SKIP_LARGE_ZIP === '1';
  it.skipIf(skipLarge)('writes and reads an entry above 4 GiB with ZIP64 records', async (context) => {
    const total = 4 * GIB + 1024 * 1024;
    const path = pathFor('large.zip');
    const writer = new ZipArchiveWriter();
    const piped = pipeline(writer.readable, createWriteStream(path));
    await writer.addBuffer('manifest.json', '{"first":true}');
    await writer.addStream('tasks/t/branch.bundle', zeros(total), { method: 'store' });
    await writer.addBuffer('done.json', '{"complete":true}');
    await writer.finalize();
    await piped;
    expect((await stat(path)).size).toBeGreaterThan(total);

    const reader = await ZipArchiveReader.open(path);
    try {
      expect(reader.entries.map(entry => entry.name)).toEqual(['manifest.json', 'tasks/t/branch.bundle', 'done.json']);
      const big = reader.entry('tasks/t/branch.bundle')!;
      expect(big.size).toBe(total);
      expect(big.compressedSize).toBe(total);
      expect(reader.entry('done.json')!.offset).toBeGreaterThan(4 * GIB);
      const counter = new Counter();
      await pipeline(reader.openEntry('tasks/t/branch.bundle'), counter);
      expect(counter.bytes).toBe(total);
      expect(counter.crc).toBe(big.crc32);
      expect((await reader.readEntryBuffer('done.json', 100)).toString('utf8')).toBe('{"complete":true}');
    } finally { await reader.close(); }

    const result = await tool('unzip', ['-t', path]);
    if (result === null) context.skip(); else expect(result.stdout).toContain('No errors detected');
    await rm(path, { force: true });
  }, 600_000);
});
