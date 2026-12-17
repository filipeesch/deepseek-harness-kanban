import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { KanbanError } from '../../src/shared/errors.js';
import { registerTransferRoutes } from '../../src/host/workflow-transfer/route.js';
import { encodeTransferExportQuery, TRANSFER_EXPORT_PATH, TRANSFER_IMPORT_PATH } from '../../src/shared/transfer-routes.js';
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection';

/** A context whose connection service appears only when something injects it, as the real one does. */
function harness(app: Record<string, unknown>, options: { withConnection?: boolean } = {}) {
  const routes = new Map<string, ConnectionFetchRoute>();
  const reported: unknown[] = [];
  const disposers: Array<() => Promise<void>> = [];
  const scope = {
    connection: { fetch: { register: (route: ConnectionFetchRoute) => { routes.set(route.path, route); return async () => { routes.delete(route.path); }; } } },
    effect: (setup: () => () => Promise<void>) => { disposers.push(setup()); },
  };
  const ctx = { inject: (_services: string[], callback: (value: typeof scope) => void) => { if (options.withConnection !== false) callback(scope); } };
  registerTransferRoutes(ctx as never, app as never, error => reported.push(error));
  const dispose = async (): Promise<void> => { for (const item of disposers) await item(); };
  return { routes, reported, dispose };
}
const query = encodeTransferExportQuery({ boards: [{ boardId: 'b1', level: 'tasks' }], categories: { conversations: true, attachments: true, code: false }, confirmDirty: false, progressId: 'p-1' });

describe('transfer routes', () => {
  it('registers both exact paths with the right methods and body modes, and removes them on dispose', async () => {
    const { routes, dispose } = harness({});
    expect(routes.get(TRANSFER_EXPORT_PATH)).toMatchObject({ methods: ['GET'], requestBody: 'buffered' });
    expect(routes.get(TRANSFER_IMPORT_PATH)).toMatchObject({ methods: ['POST'], requestBody: 'streaming' });
    await dispose();
    expect(routes.size).toBe(0);
  });

  it('registers nothing until the connection service exists', () => {
    const { routes } = harness({}, { withConnection: false });
    expect(routes.size).toBe(0);
  });

  it('streams the archive with a download disposition and no cache', async () => {
    const { routes } = harness({ openTransferExport: async () => ({ fileName: 'kanban-hub-x.zip', stream: Readable.from([Buffer.from('PK'), Buffer.from('data')]) }) });
    const response = await routes.get(TRANSFER_EXPORT_PATH)!.fetch(new Request('http://x' + TRANSFER_EXPORT_PATH + '?' + query));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/zip');
    expect(response.headers.get('content-disposition')).toContain('kanban-hub-x.zip');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(Buffer.from(await response.arrayBuffer()).toString()).toBe('PKdata');
  });

  it('answers a refusal as a readable error before any body, and never leaks a path', async () => {
    const refusal = harness({ openTransferExport: async () => { throw new KanbanError('TRANSFER_ACTIVE_TASKS', 'Two tasks are running.'); } });
    const refused = await refusal.routes.get(TRANSFER_EXPORT_PATH)!.fetch(new Request('http://x' + TRANSFER_EXPORT_PATH + '?' + query));
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ code: 'TRANSFER_ACTIVE_TASKS', message: 'Two tasks are running.' });
    const unexpected = harness({ openTransferExport: async () => { throw new Error('ENOENT: /Users/secret/path/file'); } });
    const hidden = await unexpected.routes.get(TRANSFER_EXPORT_PATH)!.fetch(new Request('http://x' + TRANSFER_EXPORT_PATH + '?' + query));
    const text = JSON.stringify(await hidden.json());
    expect(hidden.status).toBe(500);
    expect(text).not.toContain('/Users/secret');
    expect(unexpected.reported).toHaveLength(1);
  });

  it('refuses a malformed query with a 400 before touching the app', async () => {
    let called = false;
    const { routes } = harness({ openTransferExport: async () => { called = true; throw new Error('should not run'); } });
    const response = await routes.get(TRANSFER_EXPORT_PATH)!.fetch(new Request('http://x' + TRANSFER_EXPORT_PATH + '?boards=&progressId=p'));
    expect(response.status).toBe(400);
    expect(called).toBe(false);
  });

  it('stores an upload body and answers its identifier and size', async () => {
    let received = '';
    const { routes } = harness({ storeTransferUpload: async (body: Readable, declared: number | undefined) => { for await (const chunk of body) received += Buffer.from(chunk).toString(); return { uploadId: 'u-1', bytes: declared ?? received.length }; } });
    const response = await routes.get(TRANSFER_IMPORT_PATH)!.fetch(new Request('http://x' + TRANSFER_IMPORT_PATH, { method: 'POST', body: 'hello', headers: { 'content-length': '5' }, duplex: 'half' } as RequestInit));
    expect(await response.json()).toEqual({ uploadId: 'u-1', bytes: 5 });
    expect(received).toBe('hello');
  });

  it('reports a full disk as 507 and an unexpected upload failure without a path', async () => {
    const full = harness({ storeTransferUpload: async () => { throw new KanbanError('TRANSFER_NO_SPACE', 'No space.'); } });
    expect((await full.routes.get(TRANSFER_IMPORT_PATH)!.fetch(new Request('http://x' + TRANSFER_IMPORT_PATH, { method: 'POST', body: 'x', duplex: 'half' } as RequestInit))).status).toBe(507);
    const broken = harness({ storeTransferUpload: async () => { throw new Error('EACCES /var/secret'); } });
    const response = await broken.routes.get(TRANSFER_IMPORT_PATH)!.fetch(new Request('http://x' + TRANSFER_IMPORT_PATH, { method: 'POST', body: 'x', duplex: 'half' } as RequestInit));
    expect(JSON.stringify(await response.json())).not.toContain('/var/secret');
  });
});
