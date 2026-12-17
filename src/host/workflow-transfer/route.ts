import type { Context } from '@deepseek-ai/cordis';
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { KanbanError } from '../../shared/errors.js';
import { TRANSFER_EXPORT_PATH, TRANSFER_IMPORT_PATH, decodeTransferExportQuery } from '../../shared/transfer-routes.js';
import type { KanbanApp } from '../app.js';
import { contentDisposition } from '../task-attachments/route.js';

/**
 * The two authenticated routes an archive moves through.
 *
 * They sit on the shared API channel, so the connection applies its trust and
 * authentication first and only the owner peer reaches them. Neither route answers
 * with a host path: a failure becomes a code and a message the person can act on,
 * and an unexpected one is reported on the host and shown as a generic refusal.
 */

/** Failure codes the browser may read verbatim; anything else becomes a generic refusal. */
const SAFE_CODES = new Set([
  'TRANSFER_UNAVAILABLE', 'TRANSFER_NOTHING_SELECTED', 'BOARD_NOT_FOUND', 'HUB_NOT_FOUND', 'TRANSFER_ACTIVE_TASKS', 'TRANSFER_DIRTY_UNCONFIRMED',
  'TRANSFER_TASK_CHANGED', 'TRANSFER_NO_SPACE', 'TRANSFER_INVALID_DOCUMENT', 'TRANSFER_UPLOAD_MISSING', 'INVALID_INPUT',
]);

function failure(error: unknown, report?: (error: unknown) => void): Response {
  report?.(error);
  const code = (error as { code?: unknown }).code;
  const known = typeof code === 'string' && SAFE_CODES.has(code);
  const status = code === 'TRANSFER_UNAVAILABLE' ? 503 : code === 'TRANSFER_NO_SPACE' ? 507 : known ? 409 : 500;
  return Response.json(
    { code: known ? code : 'TRANSFER_FAILED', message: known && error instanceof KanbanError ? error.message : 'The transfer could not be completed. Check the host log for the reason.' },
    { status },
  );
}

/** The exact routes this module owns, given the route table a connection exposes. */
export function transferRoutes(app: KanbanApp, report?: (error: unknown) => void): ConnectionFetchRoute[] {
  return [
    {
      path: TRANSFER_EXPORT_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request: Request): Promise<Response> => {
        try {
          const query = decodeTransferExportQuery(new URL(request.url).searchParams);
          if (!query.ok) return Response.json({ code: 'INVALID_INPUT', message: query.message }, { status: 400 });
          // The gates run before the stream exists, so a refusal is a normal error response.
          const opened = await app.openTransferExport(query.value);
          const body = Readable.toWeb(opened.stream) as unknown as NodeReadableStream<Uint8Array>;
          // The browser cancelling the download destroys the pipeline, which aborts the writer.
          request.signal.addEventListener('abort', () => opened.stream.destroy(), { once: true });
          return new Response(body as unknown as BodyInit, {
            headers: {
              'content-type': 'application/zip',
              'content-disposition': contentDisposition(opened.fileName),
              'cache-control': 'no-store',
            },
          });
        } catch (error) { return failure(error, report); }
      },
    },
    {
      path: TRANSFER_IMPORT_PATH,
      methods: ['POST'],
      requestBody: 'streaming',
      fetch: async (request: Request): Promise<Response> => {
        try {
          if (request.body === null) return Response.json({ code: 'TRANSFER_INVALID_DOCUMENT', message: 'The request carried no file.' }, { status: 400 });
          const declared = Number(request.headers.get('content-length'));
          const body = Readable.fromWeb(request.body as unknown as NodeReadableStream<Uint8Array>);
          request.signal.addEventListener('abort', () => body.destroy(), { once: true });
          const stored = await app.storeTransferUpload(body, Number.isFinite(declared) && declared > 0 ? declared : undefined);
          return Response.json(stored, { headers: { 'cache-control': 'no-store' } });
        } catch (error) { return failure(error, report); }
      },
    },
  ];
}

/**
 * Register the download and upload routes once the connection service exists.
 *
 * The connection is an optional service that can appear after this plugin applies, so the
 * registration is made inside an injection scope: the routes join when the service does
 * and leave with it, and the plugin never reads `ctx.connection` before it is there.
 *
 * @param ctx - host context owning the route lifetime.
 * @param app - the Kanban application that owns the transfer service.
 * @param report - reports an underlying failure that the browser must not see.
 */
export function registerTransferRoutes(ctx: Context, app: KanbanApp, report?: (error: unknown) => void): void {
  ctx.inject(['connection'], scope => {
    const connection = scope.connection as unknown as { fetch: { register: (route: ConnectionFetchRoute) => () => Promise<void> } };
    for (const route of transferRoutes(app, report)) {
      scope.effect(() => connection.fetch.register(route), 'kanban: ' + route.path + ' Fetch route');
    }
  });
}
