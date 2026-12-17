import type { Readable } from 'node:stream';
import type { TransferExportQuery, TransferUploadResult } from '../../shared/transfer-routes.js';
import type { TransferPrepareRequest, TransferPrepareResult, TransferProgress, WorkflowImportDecision, WorkflowImportPlan, WorkflowImportResult, TransferProjectDecision } from '../../shared/types.js';

/**
 * The host-side surface of Hub transfer, as the application and the HTTP routes see it.
 *
 * Everything the app needs from the feature goes through this one interface, so the
 * application stays free of ZIP, Git, and session details and tests can supply a fake.
 */
export interface TransferService {
  /** Validate an export selection and report what it would do. Writes nothing. */
  prepare(request: TransferPrepareRequest & { hubId: string }): Promise<TransferPrepareResult>;
  /**
   * Start one export and return the bytes as a stream.
   *
   * The returned stream is the archive. When the export fails or is aborted after it
   * started, the stream errors and no trailer is written, so the partial file is
   * recognizable as incomplete.
   */
  openExport(query: TransferExportQuery & { hubId: string }): Promise<{ fileName: string; stream: Readable }>;
  /** Store one uploaded archive as a temporary file. */
  storeUpload(body: Readable, declaredBytes: number | undefined): Promise<TransferUploadResult>;
  /** Read what one stored upload would do to a Hub. Writes nothing. */
  read(request: { hubId: string; uploadId: string }): Promise<WorkflowImportPlan>;
  /** Apply one stored upload with the person's settlements, then remove it. */
  apply(request: { hubId: string; uploadId: string; decisions: readonly WorkflowImportDecision[]; projects: readonly TransferProjectDecision[]; progressId?: string }): Promise<WorkflowImportResult>;
  /** Delete one stored upload. */
  discard(uploadId: string): Promise<void>;
  /** The latest progress of one export or import. */
  progress(id: string): TransferProgress | null;
}
