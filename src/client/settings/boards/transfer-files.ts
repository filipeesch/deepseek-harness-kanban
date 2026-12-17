import { KanbanError } from '../../../shared/errors.js';
import { TRANSFER_IMPORT_ROUTE, type TransferUploadResult } from '../../../shared/transfer-routes.js';
import { asProblem } from '../../problem.js';

/**
 * The browser's archive transfer surface, behind one port.
 *
 * The dialogs start a download, ask for a file, and upload it through this
 * interface, so a test supplies a fake instead of reaching `document`,
 * `XMLHttpRequest`, or a real file chooser. This follows the same rule as the
 * folder picker: a host capability the client cannot assume is a port, not a
 * direct call. Nothing here reads a file into memory: the browser streams the
 * download to disk itself, and the upload hands the chosen file to the request.
 */

/** The part of a chosen file the dialogs read; the browser adapter returns the real `File`. */
export interface TransferFile { readonly name: string; readonly size: number }

/** How many bytes of the upload have left the browser. */
export interface TransferUploadProgress { readonly sent: number; readonly total: number }

export interface TransferFilePort {
  /** Hand one authenticated download URL to the browser, which saves it under the given name. */
  startDownload(url: string, fileName: string): void;
  /** Ask the person for one archive, resolving null when they cancel. */
  chooseFile(): Promise<TransferFile | null>;
  /** Stream one chosen file to the host and resolve with the upload it created. */
  upload(file: TransferFile, onProgress: (progress: TransferUploadProgress) => void): Promise<TransferUploadResult>;
}

/** The MIME type a transfer archive carries. */
export const TRANSFER_MEDIA_TYPE = 'application/zip';

/** The part of `XMLHttpRequest` the upload uses, so a test can supply a fake request. */
export interface UploadRequest {
  open(method: string, url: string): void;
  setRequestHeader(name: string, value: string): void;
  send(body: Blob): void;
  upload: { onprogress: ((event: { loaded: number; total: number; lengthComputable: boolean }) => void) | null };
  onload: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  readonly status: number;
  readonly responseText: string;
}

export interface BrowserTransferDependencies {
  /** Creates one upload request; absent uses `XMLHttpRequest`. */
  createRequest?: () => UploadRequest;
}

/**
 * Read one upload answer: the created upload, or the refusal the host wrote.
 *
 * A refusal keeps the host's code and message verbatim, because a person acts on
 * the exact text (for example the previous-format message).
 */
export function parseUploadResponse(status: number, text: string): TransferUploadResult {
  let body: unknown;
  try { body = JSON.parse(text); } catch { body = undefined; }
  if (status >= 200 && status < 300 && body !== null && typeof body === 'object') {
    const value = body as { uploadId?: unknown; bytes?: unknown };
    if (typeof value.uploadId === 'string' && value.uploadId !== '' && typeof value.bytes === 'number') return { uploadId: value.uploadId, bytes: value.bytes };
  }
  if (body !== null && typeof body === 'object') {
    const problem = asProblem(body);
    if (problem.code !== 'CLIENT_ERROR' || (body as { message?: unknown }).message !== undefined) throw new KanbanError(problem.code, problem.message, problem.details);
  }
  throw new KanbanError('TRANSFER_UPLOAD_FAILED', 'The host answered the upload with status ' + String(status) + ' and no readable result.', { status });
}

/** A fresh identifier naming the progress record of one export. */
export function newTransferProgressId(): string {
  const random = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36);
  return 'export-' + random;
}

/**
 * The real browser adapter.
 *
 * A synthetic anchor lets the browser stream the authenticated download to disk,
 * a hidden file input is the only file selection a page has, and one request
 * carries the chosen file as its body so the upload reports progress and never
 * holds the file in memory. All of it is created, used, and released here.
 */
export function createBrowserTransferPort(dependencies: BrowserTransferDependencies = {}): TransferFilePort {
  const createRequest = dependencies.createRequest ?? ((): UploadRequest => new XMLHttpRequest() as unknown as UploadRequest);
  return {
    startDownload(url, fileName) {
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName;
      anchor.rel = 'noopener';
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    },
    async chooseFile() {
      return pickFile();
    },
    upload(file, onProgress) {
      if (!(file instanceof Blob)) return Promise.reject(new KanbanError('TRANSFER_FILE_UNREADABLE', 'The chosen file cannot be read by this browser.'));
      return new Promise<TransferUploadResult>((resolve, reject) => {
        const request = createRequest();
        request.open('POST', TRANSFER_IMPORT_ROUTE);
        request.setRequestHeader('Content-Type', 'application/octet-stream');
        request.upload.onprogress = event => { if (event.lengthComputable) onProgress({ sent: event.loaded, total: event.total }); };
        request.onload = () => {
          try { resolve(parseUploadResponse(request.status, request.responseText)); }
          catch (failure) { reject(failure); }
        };
        request.onerror = () => reject(new KanbanError('TRANSFER_UPLOAD_FAILED', 'The upload could not reach the host. Check the connection and choose the file again.'));
        request.onabort = () => reject(new KanbanError('TRANSFER_UPLOAD_FAILED', 'The upload was interrupted.'));
        request.send(file);
      });
    },
  };
}

function pickFile(): Promise<File | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.zip,' + TRANSFER_MEDIA_TYPE;
    input.style.display = 'none';
    input.addEventListener('change', () => {
      const file = input.files?.[0] ?? null;
      input.remove();
      resolve(file);
    }, { once: true });
    // A cancelled selection fires no change event in every browser, so the
    // element reports the cancellation through its own cancel event when it has one.
    input.addEventListener('cancel', () => { input.remove(); resolve(null); }, { once: true });
    document.body.appendChild(input);
    try { input.click(); }
    catch (error) { input.remove(); reject(new KanbanError('TRANSFER_FILE_PICKER_FAILED', 'This browser could not open a file chooser.', { cause: error instanceof Error ? error.message : String(error) })); }
  });
}
