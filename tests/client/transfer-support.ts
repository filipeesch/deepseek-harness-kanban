import { vi } from 'vitest';
import type { TransferFile, TransferFilePort, TransferUploadProgress } from '../../src/client/settings/boards/transfer-files.js';
import type {
  ClientApi, Command, TransferPrepareResult, TransferProgress, TransferProjectCandidate, WorkflowImportEntry, WorkflowImportPlan, WorkflowImportResult,
} from '../../src/shared/types.js';

/** A fake browser transfer port that records requests and answers a selection. */
export interface FakeTransferPort extends TransferFilePort {
  downloads: Array<{ url: string; fileName: string }>;
  uploads: TransferFile[];
  chooseCalls: number;
}

export function fakeTransferPort(options: { chosen?: TransferFile | null; failWith?: unknown; uploadFailWith?: unknown; uploadId?: string; uploadProgress?: TransferUploadProgress; hold?: Promise<void> } = {}): FakeTransferPort {
  const port: FakeTransferPort = {
    downloads: [],
    uploads: [],
    chooseCalls: 0,
    startDownload(url, fileName) { port.downloads.push({ url, fileName }); },
    async chooseFile() {
      port.chooseCalls++;
      if (options.failWith !== undefined) throw options.failWith;
      return options.chosen === undefined ? null : options.chosen;
    },
    async upload(file, onProgress) {
      port.uploads.push(file);
      onProgress(options.uploadProgress ?? { sent: file.size, total: file.size });
      if (options.hold !== undefined) await options.hold;
      if (options.uploadFailWith !== undefined) throw options.uploadFailWith;
      return { uploadId: options.uploadId ?? 'upload-1', bytes: file.size };
    },
  };
  return port;
}

/** One chosen archive. */
export const ARCHIVE_FILE: TransferFile = { name: 'hub.zip', size: 2048 };

/** One preparation the host would answer for a selection with tasks. */
export function prepared(overrides: Partial<TransferPrepareResult> = {}): TransferPrepareResult {
  return {
    hubId: 'hub-1',
    boards: [{ boardId: 'board-1', name: 'Delivery', level: 'tasks', taskCount: 2 }],
    active: [], dirty: [],
    estimate: { configuration: 2048, tasks: 4096, conversations: 3 * 1024 * 1024, attachments: 512 * 1024, code: 8 * 1024 * 1024 },
    omittedPlans: [], advisories: [],
    fileName: 'kanban-hub-my-hub.zip',
    ...overrides,
  };
}

/** The plan entries and plan a read answers with. */
export function importEntry(overrides: Partial<WorkflowImportEntry> = {}): WorkflowImportEntry {
  return {
    name: 'Imported', destination: 'create', targetBoardId: null, copyName: null,
    orphaned: [], realigned: [], awaitingProjectKeys: [],
    blockReason: null, detail: null, externalScriptSources: [],
    level: 'config', taskCount: 0, conversationCount: 0, branchCount: 0,
    ...overrides,
  };
}

export function importConflict(overrides: Partial<WorkflowImportEntry> = {}): WorkflowImportEntry {
  return importEntry({ name: 'Delivery', destination: 'blocked', targetBoardId: 'board-1', copyName: 'Delivery (imported)', blockReason: 'name-conflict', detail: 'A board with this name already exists in this Hub.', ...overrides });
}

export function projectCandidate(overrides: Partial<TransferProjectCandidate> = {}): TransferProjectCandidate {
  return { key: 'web', name: 'Web', taskCount: 2, scheduleCount: 0, match: null, ...overrides };
}

export function importPlan(entries: WorkflowImportEntry[], overrides: Partial<WorkflowImportPlan> = {}): WorkflowImportPlan {
  return { hubId: 'hub-1', origin: 'Other Hub', uploadId: 'upload-1', entries, projects: [], scheduleCount: 0, planCount: 0, omittedPlans: [], ...overrides };
}

export function importResult(overrides: Partial<WorkflowImportResult> = {}): WorkflowImportResult {
  return { hubId: 'hub-1', outcomes: [], tasks: [], schedules: [], plans: [], adoptedProjects: [], ...overrides };
}

/** What the fake host answers on the transfer methods of a client API. */
export interface TransferApiOptions {
  prepare?: TransferPrepareResult | ((request: Parameters<NonNullable<ClientApi['prepareTransfer']>>[0]) => TransferPrepareResult);
  prepareFails?: unknown;
  plan?: WorkflowImportPlan;
  readFails?: unknown;
  progress?: Array<TransferProgress | null>;
  /** What applying answers with; absent answers an empty result. */
  result?: WorkflowImportResult;
  /** Observes the applied command, so a test can mirror it into the fake state. */
  onImport?: (command: Extract<Command, { type: 'hub.transfer.import' }>) => void;
}

/** The base fake API extended with the transfer methods; each is a spy. */
export function transferApi(base: ClientApi, options: TransferApiOptions = {}) {
  const queue = [...(options.progress ?? [])];
  const prepareTransfer = vi.fn(async (request: Parameters<NonNullable<ClientApi['prepareTransfer']>>[0]) => {
    if (options.prepareFails !== undefined) throw options.prepareFails;
    const value = options.prepare ?? prepared();
    return typeof value === 'function' ? value(request) : value;
  });
  const readTransfer = vi.fn(async () => {
    if (options.readFails !== undefined) throw options.readFails;
    return options.plan ?? importPlan([importEntry()]);
  });
  const discardTransfer = vi.fn(async () => undefined);
  const transferProgress = vi.fn(async () => (queue.length > 1 ? queue.shift()! : queue[0] ?? null));
  // The shared fake host predates the archive import command, so the import is answered here.
  const command = vi.fn(async (input: Command) => {
    if (input.type !== 'hub.transfer.import') return base.command(input);
    options.onImport?.(input);
    return { ...(await base.snapshot()), workflowImport: options.result ?? importResult() };
  });
  const api: ClientApi = {
    ...base,
    command,
    ...(options.prepare === undefined && options.prepareFails === undefined ? {} : { prepareTransfer }),
    ...(options.plan === undefined && options.readFails === undefined ? {} : { readTransfer, discardTransfer }),
    transferProgress,
  };
  return { api, command, prepareTransfer, readTransfer, discardTransfer, transferProgress };
}
