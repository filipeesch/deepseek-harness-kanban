import { ALL_TRANSFER_CATEGORIES, TRANSFER_LEVELS, type TransferBoardSelection, type TransferCategories, type TransferLevel } from './types.js';

/**
 * The two authenticated routes an archive moves through, and the pure query
 * encoding the browser and the host share so neither can disagree about it.
 *
 * Both routes sit on the shared API channel, which applies the connection's trust
 * and authentication first. The download is a GET the browser saves natively, and
 * the upload is a POST whose body is streamed to a temporary file on the host.
 */
export const TRANSFER_EXPORT_PATH = '/api/kanban/hub-export';
export const TRANSFER_IMPORT_PATH = '/api/kanban/hub-import';
/** The same paths as the browser writes them, without the leading slash. */
export const TRANSFER_EXPORT_ROUTE = TRANSFER_EXPORT_PATH.slice(1);
export const TRANSFER_IMPORT_ROUTE = TRANSFER_IMPORT_PATH.slice(1);

/** What the download route needs to build one archive. */
export interface TransferExportQuery {
  hubId?: string;
  boards: TransferBoardSelection[];
  categories: TransferCategories;
  /** The person confirmed that uncommitted changes of the listed checkouts are not exported. */
  confirmDirty: boolean;
  /** Names the progress record the export updates. */
  progressId: string;
}

/** The answer of a successful upload. */
export interface TransferUploadResult { uploadId: string; bytes: number }

/** The query string of one export download. */
export function encodeTransferExportQuery(query: TransferExportQuery): string {
  const params = new URLSearchParams();
  if (query.hubId !== undefined) params.set('hubId', query.hubId);
  params.set('boards', query.boards.map(board => board.boardId + ':' + board.level).join(','));
  params.set('categories', (Object.keys(ALL_TRANSFER_CATEGORIES) as Array<keyof TransferCategories>).filter(key => query.categories[key]).join(','));
  if (query.confirmDirty) params.set('confirmDirty', '1');
  params.set('progressId', query.progressId);
  return params.toString();
}

/** Read one export query back; a malformed value is reported as a message, never guessed at. */
export function decodeTransferExportQuery(params: URLSearchParams): { ok: true; value: TransferExportQuery } | { ok: false; message: string } {
  const rawBoards = params.get('boards');
  if (rawBoards === null || rawBoards.trim() === '') return { ok: false, message: 'Select at least one board to export.' };
  const boards: TransferBoardSelection[] = [];
  for (const part of rawBoards.split(',')) {
    const at = part.lastIndexOf(':');
    const boardId = at < 0 ? '' : part.slice(0, at);
    const level = at < 0 ? '' : part.slice(at + 1);
    if (boardId === '' || !(TRANSFER_LEVELS as readonly string[]).includes(level)) return { ok: false, message: 'The board selection is malformed.' };
    boards.push({ boardId, level: level as TransferLevel });
  }
  if (new Set(boards.map(board => board.boardId)).size !== boards.length) return { ok: false, message: 'A board is selected twice.' };
  const chosen = new Set((params.get('categories') ?? '').split(',').filter(value => value !== ''));
  const categories: TransferCategories = { conversations: chosen.has('conversations'), attachments: chosen.has('attachments'), code: chosen.has('code') };
  const progressId = params.get('progressId');
  if (progressId === null || !/^[A-Za-z0-9._:-]{1,128}$/.test(progressId)) return { ok: false, message: 'A progress identifier is required.' };
  const hubId = params.get('hubId') ?? undefined;
  return { ok: true, value: { ...(hubId === undefined ? {} : { hubId }), boards, categories, confirmDirty: params.get('confirmDirty') === '1', progressId } };
}
